require("dotenv").config({ quiet: true });

const TelegramBot = require("node-telegram-bot-api");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const pdf = require("pdf-parse");
const { pipeline } = require("stream/promises");

/* =========================================
   ENV VARIABLES
========================================= */

const BOT_TOKEN = process.env.BOT_TOKEN;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const JSEARCH_API_KEY = process.env.JSEARCH_API_KEY;
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";
const FALLBACK_GROQ_MODEL = "llama-3.3-70b-versatile";
const GROQ_MODEL = process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL;

if (!BOT_TOKEN) {
  console.log("BOT_TOKEN is missing in .env");
  process.exit(1);
}

if (!GROQ_API_KEY) {
  console.log("GROQ_API_KEY is missing in .env");
  process.exit(1);
}

if (!JSEARCH_API_KEY) {
  console.log("JSEARCH_API_KEY is missing in .env. Resume analysis will work, but job search will be skipped.");
}

/* =========================================
   TELEGRAM BOT
========================================= */

const bot = new TelegramBot(BOT_TOKEN, {
  polling: true,
});

const http = axios.create({
  timeout: 20000,
  headers: {
    "User-Agent": "AI Career Assistant Telegram Bot/1.0",
  },
});

console.log("AI Career Bot running...");

/* =========================================
   CONSTANTS
========================================= */

const MENU = {
  jobs: "💼 Find Jobs",
  hackathons: "🚀 Hackathons",
  roadmap: "🛣 Roadmap",
  assistant: "🤖 AI Assistant",
  menu: "🏠 Menu",
};

const TELEGRAM_SAFE_LIMIT = 3600;
const JOB_RESULTS_LIMIT = 10;
const HACKATHON_RESULTS_LIMIT = 10;
const TELEGRAM_DOWNLOAD_TIMEOUT = 120000;
const resumeFolder = path.join(__dirname, "resumes");

if (!fs.existsSync(resumeFolder)) {
  fs.mkdirSync(resumeFolder);
}

/* =========================================
   USER SESSION
========================================= */

const users = {};

function initUser(chatId) {
  if (!users[chatId]) {
    users[chatId] = {
      mode: null,
      assistantHistory: [],
    };
  }
}

/* =========================================
   MESSAGE HELPERS
========================================= */

function mainKeyboard() {
  return {
    keyboard: [
      [MENU.jobs, MENU.hackathons],
      [MENU.roadmap, MENU.assistant],
      [MENU.menu],
    ],
    resize_keyboard: true,
  };
}

function mainInlineKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "💼 Find Jobs", callback_data: "menu_jobs" },
        { text: "🚀 Hackathons", callback_data: "menu_hackathons" },
      ],
      [
        { text: "🛣 Roadmap", callback_data: "menu_roadmap" },
        { text: "🤖 AI Assistant", callback_data: "menu_assistant" },
      ],
      [{ text: "✨ Best First Step", callback_data: "menu_best_step" }],
    ],
  };
}

function buildMainMenuMessage() {
  return `<b>✨ AI Career Assistant</b>
<i>Your career command center inside Telegram.</i>

━━━━━━━━━━━━━━━━━━

💼 <b>Find Jobs</b>
Upload your resume PDF. I score it, improve it, and send 10 matching jobs one by one with apply buttons.

🚀 <b>Hackathons</b>
Get live hackathons with prize, dates, location, themes, and register buttons.

🛣 <b>Roadmap</b>
Ask for any role. I send a learning path, projects, YouTube classes, Wikipedia, and research-paper links.

🤖 <b>AI Assistant</b>
Short, sharp answers for resumes, projects, interviews, skills, coding, and career decisions.

━━━━━━━━━━━━━━━━━━
<b>Choose your next move below.</b>`;
}

async function promptJobs(chatId) {
  users[chatId].mode = "job";

  return sendHtml(
    chatId,
    `💼 <b>Resume Job Finder</b>

Send your resume as a <b>PDF file</b>.

I will return:
✅ Resume score
✅ Skills and missing skills
✅ Career advice
✅ 10 matching jobs with details
✅ Apply buttons for each job`,
    {
      reply_markup: {
        inline_keyboard: [[{ text: "🏠 Back to Menu", callback_data: "menu_home" }]],
      },
    }
  );
}

async function promptRoadmap(chatId) {
  users[chatId].mode = "roadmap";

  return sendHtml(
    chatId,
    `🛣 <b>Career Roadmap Builder</b>

Send your target role.

Examples:
• AI Engineer
• Full Stack Developer
• Cybersecurity Analyst
• Data Scientist

I will include learning order, projects, interview prep, YouTube classes, Wikipedia, and research papers.`,
    {
      reply_markup: {
        inline_keyboard: [[{ text: "🏠 Back to Menu", callback_data: "menu_home" }]],
      },
    }
  );
}

async function promptAssistant(chatId) {
  users[chatId].mode = "assistant";

  return sendHtml(
    chatId,
    `🤖 <b>AI Assistant</b>

Ask like normal chat.

Try:
• Improve my resume summary
• Give project ideas for AI
• Explain React hooks simply
• Prepare me for HR interview

I will keep replies concise, useful, and action-focused.`,
    {
      reply_markup: {
        inline_keyboard: [[{ text: "🏠 Back to Menu", callback_data: "menu_home" }]],
      },
    }
  );
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };

    return entities[char];
  });
}

function stripHtml(value = "") {
  return String(value)
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function compactText(value = "", maxLength = 120) {
  const text = stripHtml(value);

  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 1).trim()}…`;
}

function compactMultilineText(value = "", maxLength = 900) {
  const text = String(value)
    .replace(/<[^>]*>/g, "")
    .replace(/\r/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 1).trim()}…`;
}

function normalizePlainText(value = "") {
  return String(value)
    .replace(/<[^>]*>/g, "")
    .replace(/\r/g, "")
    .replace(/\t/g, " ")
    .replace(/[ ]{2,}/g, " ")
    .trim();
}

function formatDate(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return date.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function splitMessage(text, limit = TELEGRAM_SAFE_LIMIT) {
  const chunks = [];
  const blocks = String(text).split(/\n{2,}/);
  let current = "";

  for (const block of blocks) {
    const next = current ? `${current}\n\n${block}` : block;

    if (next.length <= limit) {
      current = next;
      continue;
    }

    if (current) {
      chunks.push(current);
      current = "";
    }

    if (block.length <= limit) {
      current = block;
      continue;
    }

    for (let index = 0; index < block.length; index += limit) {
      chunks.push(block.slice(index, index + limit));
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

async function sendLongMessage(chatId, text, options = {}) {
  const chunks = splitMessage(text);

  for (let index = 0; index < chunks.length; index += 1) {
    const messageOptions = {
      disable_web_page_preview: true,
      ...options,
    };

    if (index !== chunks.length - 1) {
      delete messageOptions.reply_markup;
    }

    await bot.sendMessage(chatId, chunks[index], messageOptions);
  }
}

async function sendHtml(chatId, html, options = {}) {
  return sendLongMessage(chatId, html, {
    parse_mode: "HTML",
    ...options,
  });
}

async function sendPlain(chatId, text, options = {}) {
  return sendLongMessage(chatId, text, options);
}

async function showMainMenu(chatId) {
  users[chatId].mode = null;

  await sendHtml(chatId, buildMainMenuMessage(), {
    reply_markup: mainInlineKeyboard(),
  });

  return bot.sendMessage(chatId, "⌨️ Quick keyboard is ready below.", {
    reply_markup: mainKeyboard(),
  });
}

async function showTyping(chatId) {
  try {
    await bot.sendChatAction(chatId, "typing");
  } catch (error) {
    console.log("CHAT ACTION ERROR:", error.message);
  }
}

async function downloadTelegramFile(fileUrl, destinationPath) {
  try {
    const response = await axios.get(fileUrl, {
      responseType: "stream",
      timeout: TELEGRAM_DOWNLOAD_TIMEOUT,
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
      headers: {
        "User-Agent": "AI Career Assistant Telegram Bot/1.0",
      },
    });

    await pipeline(response.data, fs.createWriteStream(destinationPath));

    const stats = fs.statSync(destinationPath);

    if (!stats.size) {
      throw new Error("Downloaded file is empty");
    }

    return destinationPath;
  } catch (error) {
    throw new Error(`RESUME_DOWNLOAD_FAILED: ${error.message}`);
  }
}

/* =========================================
   AI HELPERS
========================================= */

async function askGroq({ prompt, system, maxTokens = 1200, history = [], temperature = 0.2, model = GROQ_MODEL }) {
  const messages = [];

  if (system) {
    messages.push({
      role: "system",
      content: system,
    });
  }

  for (const item of history.slice(-8)) {
    if (item?.role && item?.content) {
      messages.push({
        role: item.role,
        content: item.content,
      });
    }
  }

  messages.push({
    role: "user",
    content: prompt,
  });

  const modelCandidates = [...new Set([model, FALLBACK_GROQ_MODEL].filter(Boolean))];
  let lastError;

  for (const modelName of modelCandidates) {
    try {
      const response = await http.post(
        "https://api.groq.com/openai/v1/chat/completions",
        {
          model: modelName,
          messages,
          temperature,
          max_tokens: maxTokens,
        },
        {
          headers: {
            Authorization: `Bearer ${GROQ_API_KEY}`,
            "Content-Type": "application/json",
          },
        }
      );

      const content = response.data?.choices?.[0]?.message?.content?.trim();

      if (content) {
        return content;
      }

      lastError = new Error(`Empty response from ${modelName}`);
      console.log(`GROQ MODEL ERROR (${modelName}): Empty response`);
    } catch (error) {
      lastError = error;
      console.log(`GROQ MODEL ERROR (${modelName}):`, error.response?.data || error.message);
    }
  }

  throw lastError;
}

function rememberAssistantMessage(chatId, role, content) {
  users[chatId].assistantHistory.push({
    role,
    content: compactText(content, 1200),
  });

  users[chatId].assistantHistory = users[chatId].assistantHistory.slice(-8);
}

function youtubeSearchUrl(query) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
}

function webSearchUrl(query) {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

function wikipediaSearchUrl(query) {
  return `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(query)}`;
}

function googleScholarUrl(query) {
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(query)}`;
}

function googleResearchPdfUrl(query) {
  return webSearchUrl(`${query} research paper filetype:pdf`);
}

function getRoadmapConcepts(targetCareer) {
  const role = targetCareer.toLowerCase();

  if (role.includes("ai") || role.includes("machine learning") || role.includes("ml") || role.includes("data scientist")) {
    return ["Python basics", "Math for AI and ML", "Machine learning", "Deep learning", "Generative AI", "MLOps"];
  }

  if (role.includes("web") || role.includes("frontend") || role.includes("full stack")) {
    return ["HTML CSS", "JavaScript", "React.js", "Node.js Express", "MongoDB", "Deployment"];
  }

  if (role.includes("backend")) {
    return ["JavaScript or Java basics", "Node.js Express", "Databases SQL MongoDB", "REST APIs", "Authentication", "System design basics"];
  }

  if (role.includes("cyber") || role.includes("security")) {
    return ["Networking basics", "Linux", "Web security", "OWASP Top 10", "Ethical hacking labs", "Security interview prep"];
  }

  if (role.includes("data analyst") || role.includes("analyst")) {
    return ["Excel", "SQL", "Python for data analysis", "Power BI or Tableau", "Statistics", "Data analyst projects"];
  }

  return [
    `${targetCareer} basics`,
    `${targetCareer} tools`,
    `${targetCareer} projects`,
    `${targetCareer} interview preparation`,
  ];
}

function buildRoadmapResourceMessage(targetCareer) {
  const role = compactText(targetCareer, 80);
  const concepts = getRoadmapConcepts(targetCareer);
  const conceptLinks = concepts
    .map((concept, index) => {
      const query = `${concept} ${targetCareer} full course tutorial`;
      return `${index + 1}. <a href="${youtubeSearchUrl(query)}">${escapeHtml(concept)} class</a>`;
    })
    .join("\n");

  return `🎬 <b>Classes & YouTube Links</b>
Role: <b>${escapeHtml(role)}</b>

▶️ <a href="${youtubeSearchUrl(`${targetCareer} complete roadmap`)}">Complete YouTube roadmap</a>
🎓 <a href="${youtubeSearchUrl(`${targetCareer} full course for beginners`)}">Full beginner course</a>
🧪 <a href="${youtubeSearchUrl(`${targetCareer} projects step by step`)}">Project-based classes</a>
🎤 <a href="${youtubeSearchUrl(`${targetCareer} interview preparation`)}">Interview preparation videos</a>

<b>Concept Classes</b>
${conceptLinks}

<b>More Free Class Searches</b>
📚 <a href="${webSearchUrl(`freeCodeCamp ${targetCareer} full course`)}">freeCodeCamp classes</a>
🏛 <a href="${webSearchUrl(`NPTEL ${targetCareer} course`)}">NPTEL classes</a>
🧭 <a href="${webSearchUrl(`${targetCareer} roadmap.sh`)}">Roadmap.sh style guide</a>

<b>Reference & Research</b>
🌐 <a href="${wikipediaSearchUrl(targetCareer)}">Wikipedia overview</a>
🔬 <a href="${googleScholarUrl(`${targetCareer} research papers`)}">Google Scholar research papers</a>
📄 <a href="${googleResearchPdfUrl(targetCareer)}">Google research paper PDFs</a>`;
}

async function sendRoadmapResources(chatId, targetCareer) {
  return sendHtml(chatId, buildRoadmapResourceMessage(targetCareer), {
    reply_markup: {
      inline_keyboard: [
        [
          { text: "▶️ Roadmap Video", url: youtubeSearchUrl(`${targetCareer} complete roadmap`) },
          { text: "🎓 Full Course", url: youtubeSearchUrl(`${targetCareer} full course for beginners`) },
        ],
        [
          { text: "🧪 Projects", url: youtubeSearchUrl(`${targetCareer} projects step by step`) },
          { text: "🎤 Interview", url: youtubeSearchUrl(`${targetCareer} interview preparation`) },
        ],
        [
          { text: "🌐 Wikipedia", url: wikipediaSearchUrl(targetCareer) },
          { text: "🔬 Research Papers", url: googleScholarUrl(`${targetCareer} research papers`) },
        ],
      ],
    },
  });
}

/* =========================================
   HACKATHONS
========================================= */

async function fetchHackathonsByStatus(status) {
  const response = await http.get("https://devpost.com/api/hackathons", {
    params: {
      page: 1,
      "status[]": status,
    },
    headers: {
      Accept: "application/json",
    },
  });

  return response.data?.hackathons || [];
}

async function fetchHackathons() {
  const statuses = ["open", "upcoming"];
  const results = await Promise.allSettled(statuses.map((status) => fetchHackathonsByStatus(status)));
  const seen = new Set();
  const hackathons = [];

  for (const result of results) {
    if (result.status !== "fulfilled") {
      console.log("HACKATHON FETCH ERROR:", result.reason?.response?.data || result.reason?.message);
      continue;
    }

    for (const hackathon of result.value) {
      if (!hackathon?.id || seen.has(hackathon.id)) {
        continue;
      }

      seen.add(hackathon.id);
      hackathons.push(hackathon);
    }
  }

  return hackathons;
}

function cleanPrizeAmount(value) {
  const prize = stripHtml(value).replace(/\s+/g, "");

  if (!prize || prize === "$0") {
    return "Non-cash / not listed";
  }

  return prize;
}

function formatHackathonCard(hackathon, index) {
  const title = escapeHtml(compactText(hackathon.title, 90));
  const organization = escapeHtml(compactText(hackathon.organization_name || "Devpost community", 80));
  const location = escapeHtml(hackathon.displayed_location?.location || "Online");
  const dates = escapeHtml(hackathon.submission_period_dates || hackathon.time_left_to_submission || "Dates TBA");
  const status = hackathon.open_state === "open" ? "Open now" : "Upcoming";
  const prize = escapeHtml(cleanPrizeAmount(hackathon.prize_amount));
  const registrations = Number(hackathon.registrations_count || 0).toLocaleString("en-IN");
  const themes =
    hackathon.themes
      ?.slice(0, 3)
      .map((theme) => theme.name)
      .filter(Boolean)
      .join(", ") || "Open theme";
  const url = escapeHtml(hackathon.url || "https://devpost.com/hackathons");
  const action = hackathon.open_state === "open" ? "Apply / Register" : "View details";

  return `<b>Hackathon ${index}/${HACKATHON_RESULTS_LIMIT}</b>

🏢 <b>Organizer:</b> ${organization}
🚀 <b>Event:</b> ${title}
📍 <b>Location:</b> ${location}
📌 <b>Status:</b> ${escapeHtml(status)}
📅 <b>Dates:</b> ${dates}
⏳ <b>Deadline:</b> ${escapeHtml(hackathon.time_left_to_submission || "Check event page")}
🏆 <b>Prize:</b> ${prize}
👥 <b>Registered:</b> ${registrations}

🧩 <b>Themes</b>
${escapeHtml(themes)}

🔗 <a href="${url}">${action}</a>`;
}

async function handleHackathons(chatId) {
  users[chatId].mode = null;
  await showTyping(chatId);
  await sendHtml(chatId, "🔍 <b>Searching hackathons...</b>\nChecking Devpost for open and upcoming events.");

  const hackathons = await fetchHackathons();

  if (!hackathons.length) {
    return sendHtml(
      chatId,
      "I could not find live hackathons from Devpost right now.\n\nYou can still browse:\n<a href=\"https://devpost.com/hackathons\">Devpost</a> · <a href=\"https://unstop.com/hackathons\">Unstop</a> · <a href=\"https://mlh.io/events\">MLH</a>"
    );
  }

  return sendHackathonCards(chatId, hackathons);
}

async function sendHackathonCards(chatId, hackathons) {
  const limitedHackathons = hackathons.slice(0, HACKATHON_RESULTS_LIMIT);

  await sendHtml(
    chatId,
    `✅ <b>Found ${limitedHackathons.length} hackathons</b>\nI will send each hackathon separately with details and an open/register button.`
  );

  for (let index = 0; index < limitedHackathons.length; index += 1) {
    const hackathon = limitedHackathons[index];
    const eventUrl = hackathon.url || "https://devpost.com/hackathons";
    const submitUrl = hackathon.start_a_submission_url || eventUrl;
    const inlineKeyboard = [
      [{ text: hackathon.open_state === "open" ? "🚀 Register / Apply" : "🚀 Open Hackathon", url: submitUrl }],
      [{ text: "🔎 View Details", url: eventUrl }],
    ];

    await sendHtml(chatId, formatHackathonCard(hackathon, index + 1), {
      reply_markup: {
        inline_keyboard: inlineKeyboard,
      },
    });
  }
}

/* =========================================
   JOBS
========================================= */

function buildJobQuery(resumeText) {
  const lowerResume = resumeText.toLowerCase();

  if (
    lowerResume.includes("gen ai") ||
    lowerResume.includes("generative ai") ||
    lowerResume.includes("machine learning") ||
    lowerResume.includes("artificial intelligence")
  ) {
    return "AI Machine Learning Engineer in India";
  }

  if (lowerResume.includes("data analyst") || lowerResume.includes("data science")) {
    return "Data Analyst in India";
  }

  if (lowerResume.includes("cybersecurity") || lowerResume.includes("security")) {
    return "Cybersecurity Analyst in India";
  }

  if (lowerResume.includes("react") || lowerResume.includes("frontend")) {
    return "Frontend Developer in India";
  }

  if (lowerResume.includes("node") || lowerResume.includes("backend")) {
    return "Backend Developer in India";
  }

  return "Software Developer in India";
}

async function searchJobs(query) {
  if (!JSEARCH_API_KEY) {
    return [];
  }

  const response = await http.get("https://jsearch.p.rapidapi.com/search", {
    params: {
      query,
      page: "1",
      num_pages: "1",
      date_posted: "month",
    },
    headers: {
      "X-RapidAPI-Key": JSEARCH_API_KEY,
      "X-RapidAPI-Host": "jsearch.p.rapidapi.com",
    },
  });

  return response.data?.data || [];
}

function getApplyUrl(job) {
  return job.job_apply_link || job.apply_options?.[0]?.apply_link || job.job_google_link || "";
}

function getJobLocation(job) {
  return (
    job.job_location ||
    [job.job_city, job.job_state, job.job_country].filter(Boolean).join(", ") ||
    "Location not listed"
  );
}

function getJobDeadline(job) {
  const rawDeadline =
    job.job_offer_expiration_datetime_utc ||
    job.job_offer_expiration_date ||
    job.application_deadline ||
    job.valid_through;

  if (rawDeadline) {
    return formatDate(rawDeadline);
  }

  return "Not listed by source - apply as soon as possible";
}

function getSalary(job) {
  if (job.job_salary_string) {
    return job.job_salary_string;
  }

  if (job.job_salary) {
    return job.job_salary;
  }

  if (job.job_min_salary || job.job_max_salary) {
    const currency = job.job_salary_currency || "";
    const period = job.job_salary_period ? ` / ${job.job_salary_period}` : "";
    const min = job.job_min_salary ? `${currency}${job.job_min_salary}` : "";
    const max = job.job_max_salary ? `${currency}${job.job_max_salary}` : "";

    return [min, max].filter(Boolean).join(" - ") + period;
  }

  return "Not listed";
}

function getCompanyDetails(job) {
  const details = [];

  if (job.employer_website) {
    details.push(`Website: ${job.employer_website}`);
  }

  if (job.employer_company_type) {
    details.push(`Type: ${job.employer_company_type}`);
  }

  if (job.job_publisher) {
    details.push(`Source: ${job.job_publisher}`);
  }

  return details.length ? details.join("\n") : "Company details not listed by source";
}

function getDescriptionLines(job) {
  const highlights = job.job_highlights || {};
  const highlightKeys = ["Responsibilities", "Qualifications", "Requirements", "Benefits"];
  const highlightLines = [];

  for (const key of highlightKeys) {
    const values = highlights[key];

    if (!Array.isArray(values)) {
      continue;
    }

    for (const value of values) {
      if (highlightLines.length >= 5) {
        break;
      }

      const line = normalizePlainText(value);

      if (line) {
        highlightLines.push(line);
      }
    }
  }

  if (highlightLines.length) {
    return highlightLines;
  }

  return normalizePlainText(job.job_description)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 25)
    .slice(0, 5);
}

function formatJobDescription(job) {
  const lines = getDescriptionLines(job);

  if (!lines.length) {
    return "Description not listed by source.";
  }

  const description = lines.map((line) => `• ${line}`).join("\n");
  return compactMultilineText(description, 900);
}

function formatJobCard(job, index, total = JOB_RESULTS_LIMIT) {
  const title = escapeHtml(compactText(job.job_title || "Untitled role", 90));
  const company = escapeHtml(compactText(job.employer_name || "Company not listed", 90).toUpperCase());
  const companyRaw = escapeHtml(compactText(job.employer_name || "Company not listed", 90));
  const location = escapeHtml(getJobLocation(job));
  const type = escapeHtml(job.job_employment_type || "Type not listed");
  const source = escapeHtml(job.job_publisher || "Job source");
  const applyLink = escapeHtml(getApplyUrl(job));
  const posted = escapeHtml(job.job_posted_at || job.job_posted_at_datetime_utc || "Posted date not listed");
  const remote = job.job_is_remote ? "Yes" : "No";
  const deadline = escapeHtml(getJobDeadline(job));
  const salary = escapeHtml(getSalary(job));
  const companyDetails = escapeHtml(getCompanyDetails(job));
  const description = escapeHtml(formatJobDescription(job));

  return `<b>Job ${index}/${total}</b>

🏢 <b>${company}</b>
💼 <b>Role:</b> ${title}
📍 <b>Location:</b> ${location}
🌐 <b>Remote:</b> ${remote}
🧾 <b>Type:</b> ${type}
💰 <b>Salary:</b> ${salary}
🕒 <b>Posted:</b> ${posted}
⏳ <b>Last date:</b> ${deadline}

🏛 <b>Company Details</b>
${companyDetails}

📝 <b>Description</b>
${description}

${applyLink ? `🔗 <a href="${applyLink}">Apply Now</a>` : "🔗 Apply link not available"}

<i>${companyRaw} · ${source}</i>`;
}

async function sendJobCards(chatId, jobs, query) {
  const limitedJobs = jobs.slice(0, JOB_RESULTS_LIMIT);

  await sendHtml(
    chatId,
    `✅ <b>Found ${limitedJobs.length} jobs</b>\nSearch used: <b>${escapeHtml(query)}</b>\nI will send each job separately with details and an apply button.`
  );

  for (let index = 0; index < limitedJobs.length; index += 1) {
    const job = limitedJobs[index];
    const applyUrl = getApplyUrl(job);
    const inlineKeyboard = [];

    if (applyUrl) {
      inlineKeyboard.push([{ text: "🚀 Apply Now", url: applyUrl }]);
    }

    if (job.employer_website) {
      inlineKeyboard.push([{ text: "🏢 Company Website", url: job.employer_website }]);
    }

    const messageOptions = inlineKeyboard.length
      ? {
          reply_markup: {
            inline_keyboard: inlineKeyboard,
          },
        }
      : {};

    await sendHtml(chatId, formatJobCard(job, index + 1, limitedJobs.length), messageOptions);
  }
}

/* =========================================
   COMMANDS
========================================= */

bot.onText(/^\/start\b/, async (msg) => {
  const chatId = msg.chat.id;
  initUser(chatId);
  await showMainMenu(chatId);
});

bot.onText(/^\/menu\b/, async (msg) => {
  const chatId = msg.chat.id;
  initUser(chatId);
  await showMainMenu(chatId);
});

bot.onText(/^\/hackathons\b/, async (msg) => {
  const chatId = msg.chat.id;
  initUser(chatId);
  await handleHackathons(chatId);
});

bot.onText(/^\/jobs\b/, async (msg) => {
  const chatId = msg.chat.id;
  initUser(chatId);
  await promptJobs(chatId);
});

bot.onText(/^\/roadmap\b/, async (msg) => {
  const chatId = msg.chat.id;
  initUser(chatId);
  await promptRoadmap(chatId);
});

bot.onText(/^\/assistant\b/, async (msg) => {
  const chatId = msg.chat.id;
  initUser(chatId);
  await promptAssistant(chatId);
});

bot.on("callback_query", async (query) => {
  try {
    const chatId = query.message?.chat?.id;

    if (!chatId) {
      return;
    }

    await bot.answerCallbackQuery(query.id);

    if (query.data === "menu_home") {
      await showMainMenu(chatId);
    }

    if (query.data === "menu_jobs") {
      await promptJobs(chatId);
    }

    if (query.data === "menu_hackathons") {
      await handleHackathons(chatId);
    }

    if (query.data === "menu_roadmap") {
      await promptRoadmap(chatId);
    }

    if (query.data === "menu_assistant") {
      await promptAssistant(chatId);
    }

    if (query.data === "menu_best_step") {
      await sendHtml(
        chatId,
        "✨ <b>Best first step</b>\nUpload your resume in <b>Find Jobs</b>. That gives the bot real context, so job search, advice, and roadmap suggestions become much better.",
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "💼 Start With Resume", callback_data: "menu_jobs" }],
              [{ text: "🏠 Back to Menu", callback_data: "menu_home" }],
            ],
          },
        }
      );
    }

    if (query.data === "refresh_hackathons") {
      await handleHackathons(chatId);
    }
  } catch (error) {
    console.log("CALLBACK ERROR:", error.response?.data || error.message);
  }
});

/* =========================================
   MESSAGE HANDLER
========================================= */

bot.on("message", async (msg) => {
  try {
    const chatId = msg.chat.id;
    const text = msg.text?.trim();

    initUser(chatId);

    if (!text) {
      return;
    }

    if (text === MENU.menu) {
      return showMainMenu(chatId);
    }

    if (text.startsWith("/")) {
      return;
    }

    /* ================= JOB ================= */

    if (text === MENU.jobs || text === "/jobs") {
      return promptJobs(chatId);
    }

    /* ================= HACKATHON ================= */

    if (text === MENU.hackathons || text === "/hackathons") {
      return handleHackathons(chatId);
    }

    /* ================= ROADMAP ================= */

    if (text === MENU.roadmap || text === "/roadmap") {
      return promptRoadmap(chatId);
    }

    /* ================= AI ASSISTANT ================= */

    if (text === MENU.assistant || text === "/assistant") {
      return promptAssistant(chatId);
    }

    /* ================= ROADMAP AI ================= */

    if (users[chatId].mode === "roadmap") {
      await showTyping(chatId);
      await sendHtml(chatId, "🧠 <b>Building your roadmap...</b>");

      const reply = await askGroq({
        system:
          "You are a senior career mentor and technical roadmap planner. Be accurate, practical, and specific. Format for Telegram. Use short sections, bullets, and a clear weekly path. Do not invent certifications, salaries, dates, or links. Do not use markdown tables. Keep the roadmap motivating but concise.",
        prompt: `Create a career roadmap for becoming a ${text}.

Include:
1. What this role does
2. Core skills in learning order
3. Tools and technologies
4. Concept-wise study plan
5. 3 portfolio projects
6. Interview preparation
7. 30-day action plan

Do not include YouTube links. I will add verified search links separately.
Keep it under 3000 characters.`,
        maxTokens: 1400,
        temperature: 0.15,
      });

      await sendPlain(chatId, reply);
      return sendRoadmapResources(chatId, text);
    }

    /* ================= AI CHAT ================= */

    if (users[chatId].mode === "assistant") {
      await showTyping(chatId);

      const reply = await askGroq({
        system:
          "You are a careful, accurate AI career and technical assistant inside Telegram. Reply like a sharp chat mentor, not like an essay. Start with the direct answer in one line. Then give 3-6 compact bullets or steps. End with one best next move. Keep most answers under 1200 characters unless the user asks for code, a plan, or a long explanation. If current facts are required, say what must be verified. Do not invent facts. Do not use markdown tables.",
        prompt: text,
        history: users[chatId].assistantHistory,
        maxTokens: 900,
        temperature: 0.2,
      });

      rememberAssistantMessage(chatId, "user", text);
      rememberAssistantMessage(chatId, "assistant", reply);

      return sendPlain(chatId, reply);
    }
  } catch (error) {
    console.log("MESSAGE ERROR:", error.response?.data || error.message);
    await sendHtml(msg.chat.id, "⚠️ <b>Something went wrong.</b>\nPlease try again in a moment.");
  }
});

/* =========================================
   DOCUMENT HANDLER
========================================= */

bot.on("document", async (msg) => {
  try {
    const chatId = msg.chat.id;

    initUser(chatId);

    if (users[chatId].mode !== "job") {
      return;
    }

    const fileName = msg.document.file_name || "";
    const isPdf = msg.document.mime_type === "application/pdf" || fileName.toLowerCase().endsWith(".pdf");

    if (!isPdf) {
      return sendHtml(chatId, "⚠️ <b>Please upload a PDF resume.</b>\nOther file types are not supported yet.");
    }

    await sendHtml(chatId, "📥 <b>Downloading your resume...</b>");

    /* ================= GET FILE ================= */

    const fileId = msg.document.file_id;
    const file = await bot.getFile(fileId);
    const fileUrl = `https://api.telegram.org/file/bot${BOT_TOKEN}/${file.file_path}`;

    /* ================= DOWNLOAD PDF ================= */

    const pdfPath = path.join(resumeFolder, `${chatId}.pdf`);
    await downloadTelegramFile(fileUrl, pdfPath);

    await sendHtml(chatId, "📄 <b>Reading your resume...</b>");

    /* ================= READ PDF ================= */

    const dataBuffer = fs.readFileSync(pdfPath);
    const pdfData = await pdf(dataBuffer);
    const resumeText = pdfData.text;

    if (!resumeText || resumeText.trim().length < 30) {
      return sendHtml(chatId, "⚠️ <b>I could not read this PDF properly.</b>\nPlease upload a text-based resume PDF, not a scanned image.");
    }

    await sendHtml(chatId, "🤖 <b>Analyzing your resume...</b>");

    /* ================= AI ANALYSIS ================= */

    const analysis = await askGroq({
      system:
        "You are a senior resume reviewer and career coach for students and early-career developers. Be direct, accurate, and practical. Return a concise Telegram-friendly report with short bullets. Do not use markdown tables.",
      prompt: `Analyze this resume:

${resumeText.slice(0, 12000)}

Give:
1. Resume score out of 100
2. Strong skills
3. Strengths
4. Weaknesses
5. Best job roles
6. Missing skills
7. Career advice
8. Next 7-day action plan

Keep it under 3500 characters.`,
      maxTokens: 1300,
    });

    await sendPlain(chatId, analysis);

    /* ================= JOB SEARCH ================= */

    if (!JSEARCH_API_KEY) {
      return sendHtml(chatId, "⚠️ <b>Job search is disabled.</b>\nAdd JSEARCH_API_KEY in .env to enable job results.");
    }

    const jobQuery = buildJobQuery(resumeText);
    await sendHtml(chatId, `🌍 <b>Finding jobs...</b>\nSearch query: <b>${escapeHtml(jobQuery)}</b>`);

    const jobs = await searchJobs(jobQuery);

    if (!jobs.length) {
      return sendHtml(chatId, "I could not find matching jobs right now. Try again later or upload a more detailed resume.");
    }

    return sendJobCards(chatId, jobs, jobQuery);
  } catch (error) {
    console.log("DOCUMENT ERROR:", error.response?.data || error.message);

    if (error.message?.startsWith("RESUME_DOWNLOAD_FAILED")) {
      return sendHtml(
        msg.chat.id,
        "⚠️ <b>Resume download failed.</b>\nThe PDF took too long to download from Telegram. Please resend the PDF, or upload a smaller/compressed resume file and try again."
      );
    }

    return sendHtml(msg.chat.id, "⚠️ <b>Resume analysis failed.</b>\nPlease try again with a clear PDF resume.");
  }
});

bot.on("polling_error", (error) => {
  console.log("POLLING ERROR:", error.response?.data || error.message);
});
