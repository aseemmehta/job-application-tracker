/* Transparent, multi-domain client-side ATS scorer (0-100) modeled on job-radar.
   Runs 100% locally in the browser across Software Engineering, Data Science/ML,
   Analytics/BI, Cloud/DevOps, Frontend, Security, and Enterprise stacks.

   Scores 5 signals (re-weighted automatically when a signal is absent):
   - Skills and keywords (45%, required weighted 2x over preferred)
   - Requirement coverage (25%, lightweight line-by-line similarity vs resume)
   - Job title (10%)
   - Years of experience (10%, parses Experience date ranges & ignores Education)
   - Resume readability (10%, standard sections & extractable structure)
*/

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'for', 'from',
  'had', 'has', 'have', 'he', 'her', 'here', 'him', 'his', 'how', 'i', 'if', 'in',
  'into', 'is', 'it', 'its', 'me', 'my', 'no', 'not', 'of', 'on', 'or', 'our', 'out',
  'she', 'so', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these',
  'they', 'this', 'to', 'up', 'us', 'was', 'we', 'were', 'what', 'when', 'where',
  'which', 'while', 'who', 'why', 'will', 'with', 'within', 'without', 'you', 'your',
  'about', 'above', 'across', 'after', 'all', 'also', 'am', 'among', 'any', 'around',
  'because', 'before', 'below', 'between', 'both', 'but', 'can', 'could', 'did', 'do',
  'does', 'doing', 'done', 'down', 'during', 'each', 'either', 'else', 'even', 'ever',
  'every', 'few', 'first', 'get', 'got', 'having', 'however', 'including', 'just',
  'keep', 'kind', 'know', 'last', 'least', 'less', 'let', 'like', 'likely', 'may',
  'might', 'more', 'most', 'much', 'must', 'need', 'needs', 'needed', 'new', 'now',
  'only', 'other', 'over', 'own', 'per', 'same', 'should', 'some', 'such', 'take',
  'through', 'too', 'under', 'very', 'via', 'want', 'well', 'would', 'able', 'ability',
  'strong', 'good', 'great', 'high', 'highly', 'best', 'better', 'key', 'core', 'main',
  'plus', 'using', 'used', 'use', 'based', 'driven', 'focused', 'hands', 'proven',
  'deep', 'solid', 'extensive', 'preferred', 'required', 'requirements', 'qualification',
  'qualifications', 'responsibility', 'responsibilities', 'summary', 'overview',
  'description', 'apply', 'application', 'benefits', 'compensation', 'salary', 'equity',
  'bonus', 'remote', 'hybrid', 'onsite', 'full', 'time', 'part', 'contract', 'role',
  'job', 'position', 'team', 'teams', 'work', 'working', 'works', 'candidate',
  'candidates', 'applicant', 'year', 'years', 'yr', 'yrs', 'experience', 'experienced',
  'relevant', 'minimum', 'related', 'duties', 'environment', 'business', 'technology',
  'solutions', 'products', 'support', 'build', 'design', 'develop', 'developing',
  'maintaining', 'maintain', 'enable', 'ensure', 'ensuring', 'deliver', 'delivery',
  'understand', 'understanding', 'collaborate', 'collaboration', 'partner', 'partners',
  'across', 'including', 'etc', 'eg', 'ie', 'one', 'two', 'three', 'four', 'five',
]);

/* Canonical multi-domain skill catalog.
   Each entry: [canonicalLabel, ...matchPatterns]
   Patterns are matched with safe token boundaries so C++, C#, .NET, R, Go, AI, SQL
   never false-match inside unrelated words. */
const SKILL_CATALOG = [
  // Languages
  ['java', 'java', 'j2ee', 'jdk', 'jvm'],
  ['python', 'python', 'python3'],
  ['javascript', 'javascript', 'ecmascript', 'es6'],
  ['typescript', 'typescript'],
  ['c++', 'c++', 'cpp'],
  ['c#', 'c#', 'csharp'],
  ['go', 'golang', 'go lang'],
  ['rust', 'rust', 'rustlang'],
  ['kotlin', 'kotlin'],
  ['scala', 'scala'],
  ['ruby', 'ruby'],
  ['php', 'php'],
  ['swift', 'swift'],
  ['r', 'r programming', 'rstudio', 'r language'],
  ['sql', 'sql', 't-sql', 'tsql'],
  ['pl/sql', 'pl/sql', 'plsql'],
  ['bash', 'bash', 'shell scripting', 'shell script'],
  ['html/css', 'html5', 'html', 'css3', 'css'],

  // Backend & Web Frameworks
  ['spring boot', 'spring boot', 'springboot'],
  ['spring', 'spring framework', 'spring mvc', 'spring cloud', 'spring security'],
  ['node.js', 'node.js', 'nodejs'],
  ['express', 'express.js', 'expressjs'],
  ['fastapi', 'fastapi'],
  ['django', 'django'],
  ['flask', 'flask'],
  ['.net', '.net', 'dotnet', 'asp.net'],
  ['react', 'react', 'react.js', 'reactjs'],
  ['angular', 'angular', 'angularjs'],
  ['vue.js', 'vue', 'vue.js', 'vuejs'],
  ['next.js', 'next.js', 'nextjs'],
  ['redux', 'redux'],
  ['tailwind', 'tailwind', 'tailwindcss'],
  ['hibernate', 'hibernate', 'jpa'],
  ['rest api', 'rest api', 'rest apis', 'restful', 'restful api', 'restful apis'],
  ['graphql', 'graphql'],
  ['grpc', 'grpc', 'protobuf'],
  ['websockets', 'websocket', 'websockets'],

  // Architecture & Systems
  ['microservices', 'microservices', 'microservice'],
  ['distributed systems', 'distributed systems', 'distributed system'],
  ['system design', 'system design'],
  ['event-driven', 'event-driven', 'event driven'],
  ['kafka', 'kafka', 'apache kafka'],
  ['rabbitmq', 'rabbitmq'],
  ['sqs/sns', 'sqs', 'sns', 'amazon sqs'],
  ['nginx', 'nginx'],
  ['api gateway', 'api gateway'],
  ['rate limiting', 'rate limiting', 'rate limiter'],
  ['caching', 'caching', 'cache'],
  ['performance tuning', 'performance tuning', 'performance optimization', 'query optimization'],
  ['multithreading', 'multithreading', 'concurrency', 'concurrent programming'],

  // Databases & Storage
  ['postgresql', 'postgresql', 'postgres'],
  ['mysql', 'mysql'],
  ['oracle', 'oracle db', 'oracle database', 'oracle'],
  ['mongodb', 'mongodb', 'mongo'],
  ['redis', 'redis'],
  ['elasticsearch', 'elasticsearch', 'opensearch'],
  ['cassandra', 'cassandra'],
  ['dynamodb', 'dynamodb'],
  ['sqlite', 'sqlite'],
  ['snowflake', 'snowflake'],
  ['bigquery', 'bigquery'],
  ['redshift', 'redshift'],
  ['nosql', 'nosql'],
  ['s3', 'aws s3', 'amazon s3', 's3'],

  // Cloud, DevOps & Infra
  ['aws', 'aws', 'amazon web services'],
  ['azure', 'azure', 'microsoft azure'],
  ['gcp', 'gcp', 'google cloud', 'google cloud platform'],
  ['docker', 'docker', 'containers', 'containerization'],
  ['kubernetes', 'kubernetes', 'k8s', 'eks', 'aks', 'gke'],
  ['terraform', 'terraform'],
  ['ansible', 'ansible'],
  ['helm', 'helm'],
  ['ci/cd', 'ci/cd', 'cicd', 'continuous integration', 'continuous deployment', 'continuous delivery'],
  ['github actions', 'github actions'],
  ['jenkins', 'jenkins'],
  ['gitlab ci', 'gitlab ci', 'gitlab'],
  ['linux', 'linux', 'unix'],
  ['git', 'git', 'github', 'bitbucket'],
  ['maven', 'maven'],
  ['gradle', 'gradle'],
  ['prometheus', 'prometheus'],
  ['grafana', 'grafana'],
  ['datadog', 'datadog'],
  ['splunk', 'splunk'],
  ['opentelemetry', 'opentelemetry'],

  // Security & Auth
  ['oauth 2.0', 'oauth', 'oauth2', 'oauth 2.0', 'openid connect', 'oidc'],
  ['jwt', 'jwt', 'json web token'],
  ['iam', 'iam', 'identity and access management', 'rbac', 'sso', 'saml'],
  ['sap security', 'sap security', 'sap grc'],
  ['owasp', 'owasp', 'application security', 'appsec'],

  // Testing & Quality
  ['junit', 'junit'],
  ['mockito', 'mockito'],
  ['pytest', 'pytest'],
  ['jest', 'jest'],
  ['selenium', 'selenium'],
  ['playwright', 'playwright'],
  ['cypress', 'cypress'],
  ['robot framework', 'robot framework'],
  ['unit testing', 'unit testing', 'unit tests', 'tdd', 'test-driven'],
  ['integration testing', 'integration testing', 'integration tests'],
  ['jacoco', 'jacoco', 'sonarqube'],

  // Data Science, ML & GenAI
  ['machine learning', 'machine learning'],
  ['deep learning', 'deep learning', 'neural networks', 'neural network'],
  ['generative ai', 'generative ai', 'genai', 'gen ai'],
  ['llm', 'llm', 'llms', 'large language model', 'large language models'],
  ['rag', 'rag', 'retrieval-augmented generation', 'retrieval augmented generation'],
  ['langchain', 'langchain', 'langgraph'],
  ['agentic ai', 'agentic ai', 'ai agents', 'agentic workflows'],
  ['prompt engineering', 'prompt engineering'],
  ['nlp', 'nlp', 'natural language processing'],
  ['computer vision', 'computer vision', 'opencv'],
  ['pytorch', 'pytorch'],
  ['tensorflow', 'tensorflow', 'keras'],
  ['scikit-learn', 'scikit-learn', 'sklearn'],
  ['xgboost', 'xgboost', 'lightgbm', 'catboost'],
  ['hugging face', 'hugging face', 'huggingface', 'transformers'],
  ['pandas', 'pandas'],
  ['numpy', 'numpy'],
  ['scipy', 'scipy'],
  ['statsmodels', 'statsmodels'],
  ['spark', 'apache spark', 'pyspark', 'spark'],
  ['databricks', 'databricks'],
  ['airflow', 'airflow', 'apache airflow'],
  ['dbt', 'dbt'],
  ['mlflow', 'mlflow'],
  ['mlops', 'mlops'],
  ['feature engineering', 'feature engineering'],
  ['a/b testing', 'a/b testing', 'ab testing', 'hypothesis testing', 'causal inference'],
  ['time series', 'time series', 'forecasting'],
  ['statistics', 'statistical modeling', 'statistical analysis', 'statistics', 'bayesian'],
  ['etl', 'etl', 'elt', 'data pipelines', 'data pipeline'],
  ['data modeling', 'data modeling', 'data warehouse', 'data warehousing'],
  ['vector database', 'vector database', 'vector db', 'pgvector', 'pinecone', 'faiss', 'chroma'],

  // Analytics & BI
  ['tableau', 'tableau'],
  ['power bi', 'power bi', 'powerbi'],
  ['looker', 'looker'],
  ['excel', 'microsoft excel', 'excel'],
  ['data visualization', 'data visualization'],

  // Practices & Collaboration
  ['agile', 'agile', 'scrum', 'kanban'],
  ['jira', 'jira'],
  ['confluence', 'confluence'],
  ['code review', 'code review', 'code reviews'],
  ['observability', 'observability', 'monitoring', 'logging'],
];

const SECTION_PATTERNS = [
  { key: 'summary', label: 'Summary', regex: /(?:^|\n)\s*(?:professional\s+)?(?:summary|objective|profile|about\s+me)\s*(?:\n|:|$)/im },
  { key: 'experience', label: 'Experience', regex: /(?:^|\n)\s*(?:work\s+|professional\s+)?(?:experience|employment(?:\s+history)?|career\s+history)\s*(?:\n|:|$)/im },
  { key: 'skills', label: 'Skills', regex: /(?:^|\n)\s*(?:technical\s+|core\s+|key\s+)?skills(?:\s*&\s*tools|\s+and\s+technologies)?\s*(?:\n|:|$)/im },
  { key: 'education', label: 'Education', regex: /(?:^|\n)\s*(?:education|academic\s+background|qualifications)\s*(?:\n|:|$)/im },
  { key: 'projects', label: 'Projects / Research', regex: /(?:^|\n)\s*(?:projects|selected\s+projects|research|publications?|certifications?|awards?)\s*(?:\n|:|$)/im },
];

const REQUIRED_HEADER_RE = /(?:must\s+have|required|minimum\s+qualifications?|what\s+you\s+bring|requirements|basic\s+qualifications|who\s+you\s+are|skills\s+required)/i;
const PREFERRED_HEADER_RE = /(?:nice\s+to\s+have|preferred|bonus\s+points?|good\s+to\s+have|desired|plus\s+if|optional)/i;

const MONTH_MAP = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeBoundaryRegex(pattern) {
  const escaped = escapeRegex(pattern);
  const startBoundary = /^[a-z0-9]/i.test(pattern) ? '(?:^|[^a-z0-9+#.])' : '(?:^|\\s|[(\\[,/;-])';
  const endBoundary = /[a-z0-9]$/i.test(pattern) ? '(?=$|[^a-z0-9+#])' : '(?=$|\\s|[)\\],.;:/-])';
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`, 'i');
}

// Precompile skill matchers once at module load for <2ms scoring per resume.
const COMPILED_SKILLS = SKILL_CATALOG.map(([canonical, ...aliases]) => ({
  canonical,
  matchers: aliases.map(a => makeBoundaryRegex(a)),
}));

function textHasSkill(text, skillEntry) {
  for (const re of skillEntry.matchers) {
    if (re.test(text)) return true;
  }
  return false;
}

function splitJdSections(jdText) {
  const lines = String(jdText || '').split(/\r?\n/);
  const requiredLines = [];
  const preferredLines = [];
  const generalLines = [];
  let bucket = 'general';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.length <= 95 && PREFERRED_HEADER_RE.test(trimmed) && !REQUIRED_HEADER_RE.test(trimmed)) {
      bucket = 'preferred';
    } else if (trimmed.length <= 95 && REQUIRED_HEADER_RE.test(trimmed)) {
      bucket = 'required';
    }

    if (bucket === 'preferred') preferredLines.push(trimmed);
    else if (bucket === 'required') requiredLines.push(trimmed);
    else generalLines.push(trimmed);
  }

  return {
    requiredText: requiredLines.join('\n'),
    preferredText: preferredLines.join('\n'),
    generalText: generalLines.join('\n'),
    allLines: lines.map(l => l.trim()).filter(Boolean),
  };
}

function scoreSkills(resumeText, jdText) {
  const { requiredText, preferredText, generalText } = splitJdSections(jdText);
  const primaryText = requiredText ? `${requiredText}\n${generalText}` : jdText;

  const found = [];
  const missing = [];
  let weightedTotal = 0;
  let weightedMatched = 0;

  for (const entry of COMPILED_SKILLS) {
    const inReq = requiredText ? textHasSkill(requiredText, entry) : false;
    const inGen = generalText ? textHasSkill(generalText, entry) : false;
    const inPref = preferredText ? textHasSkill(preferredText, entry) : false;

    if (!inReq && !inGen && !inPref) continue;

    // A skill in preferred-only is preferred (weight 1); in required or general JD is required (weight 2).
    const isRequired = inReq || (inGen && !inPref) || (!requiredText && !preferredText && textHasSkill(primaryText, entry));
    const weight = isRequired ? 2 : 1;
    weightedTotal += weight;

    if (textHasSkill(resumeText, entry)) {
      weightedMatched += weight;
      found.push({ label: entry.canonical, required: isRequired });
    } else {
      missing.push({ label: entry.canonical, required: isRequired });
    }
  }

  if (weightedTotal === 0) {
    return null;
  }

  // Sort missing so required skills appear first
  missing.sort((a, b) => Number(b.required) - Number(a.required) || a.label.localeCompare(b.label));
  found.sort((a, b) => Number(b.required) - Number(a.required) || a.label.localeCompare(b.label));

  return {
    score: Math.max(0, Math.min(100, Math.round((weightedMatched / weightedTotal) * 100))),
    found,
    missing,
    matchedCount: found.length,
    totalCount: found.length + missing.length,
  };
}

function tokenizeContentWords(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/c\+\+/g, ' cplusplus ')
    .replace(/c#/g, ' csharp ')
    .replace(/\.net/g, ' dotnet ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map(w => w.replace(/^-+|-+$/g, ''))
    .filter(w => w.length >= 2 && !/^\d+$/.test(w) && !STOP_WORDS.has(w));
}

/** Lightweight line-by-line requirement coverage (pure JS substitute for meaning match). */
function scoreRequirementCoverage(resumeText, jdText) {
  const resumeLines = String(resumeText || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.length >= 12);

  if (resumeLines.length === 0) return null;

  const resumeLineSets = resumeLines.map(l => new Set(tokenizeContentWords(l)));
  const resumeGlobalSet = new Set(tokenizeContentWords(resumeText));

  // Extract candidate requirement sentences/bullets from JD
  const rawChunks = String(jdText || '')
    .split(/\r?\n/)
    .flatMap(line => {
      const cleaned = line.replace(/^\s*(?:[-*•▪◦]+|\d+[.)])\s*/, '').trim();
      if (cleaned.length <= 220) return [cleaned];
      return cleaned.split(/(?<=[.!?])\s+/);
    })
    .map(s => s.trim())
    .filter(s => s.length >= 30 && s.length <= 240);

  const seen = new Set();
  const scoredLines = [];

  for (const reqLine of rawChunks) {
    const key = reqLine.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    // Skip pure headings, EEO boilerplate, or salary lines
    if (/^(?:about us|about the|our company|equal opportunity|benefits|what we offer|location|compensation)/i.test(reqLine)) {
      continue;
    }

    const reqWords = [...new Set(tokenizeContentWords(reqLine))];
    if (reqWords.length < 3) continue;

    // Best single-line overlap + global resume presence
    let bestLineSim = 0;
    for (const rSet of resumeLineSets) {
      if (rSet.size === 0) continue;
      let overlap = 0;
      for (const w of reqWords) {
        if (rSet.has(w)) overlap += 1;
      }
      const sim = overlap / Math.sqrt(reqWords.length * Math.min(rSet.size, 25));
      if (sim > bestLineSim) bestLineSim = sim;
    }

    let globalHits = 0;
    for (const w of reqWords) {
      if (resumeGlobalSet.has(w)) globalHits += 1;
    }
    const globalRatio = globalHits / reqWords.length;

    // Also credit matched canonical skills inside this requirement line
    const lineSkills = COMPILED_SKILLS.filter(s => textHasSkill(reqLine, s));
    let skillRatio = null;
    if (lineSkills.length > 0) {
      const skillHits = lineSkills.filter(s => textHasSkill(resumeText, s)).length;
      skillRatio = skillHits / lineSkills.length;
    }

    const combined =
      skillRatio != null
        ? Math.min(1, bestLineSim * 0.35 + globalRatio * 0.25 + skillRatio * 0.4)
        : Math.min(1, bestLineSim * 0.55 + globalRatio * 0.45);

    scoredLines.push({ line: reqLine, coverage: combined });
  }

  if (scoredLines.length === 0) return null;

  const avg = scoredLines.reduce((sum, x) => sum + x.coverage, 0) / scoredLines.length;
  // Calibrate into realistic 0-100 range matching job-radar's meaning match scale
  const score = Math.max(0, Math.min(100, Math.round(Math.min(1, avg * 1.45) * 100)));

  const weakRequirements = scoredLines
    .filter(x => x.coverage < 0.42)
    .sort((a, b) => a.coverage - b.coverage)
    .slice(0, 3)
    .map(x => x.line);

  return {
    score,
    weakRequirements,
  };
}

function scoreRoleTitle(resumeText, roleTitle) {
  const cleanTitle = String(roleTitle || '').trim();
  if (!cleanTitle) return null;

  // Keep actual role nouns (engineer, software, developer, scientist, analyst, senior, lead, etc.)
  // and exclude only punctuation/stop words and roman numerals/levels.
  const ignore = new Set(['i', 'ii', 'iii', 'iv', 'v', 'l1', 'l2', 'l3', 'l4', 'l5', 'level']);
  const tokens = cleanTitle
    .toLowerCase()
    .replace(/[^a-z0-9\s/+.-]/g, ' ')
    .split(/\s+/)
    .map(t => t.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''))
    .filter(t => t.length >= 2 && !STOP_WORDS.has(t) && !ignore.has(t));

  const uniqueTokens = [...new Set(tokens)];
  if (uniqueTokens.length === 0) return null;

  const titleAliases = {
    engineer: ['engineer', 'engineering', 'developer', 'sde', 'swe'],
    developer: ['developer', 'engineer', 'sde', 'swe'],
    software: ['software', 'sde', 'swe', 'backend', 'full-stack', 'fullstack'],
    senior: ['senior', 'sr', 'lead', 'staff', 'principal'],
    scientist: ['scientist', 'science', 'ml', 'machine learning'],
    analyst: ['analyst', 'analytics', 'bi'],
    backend: ['backend', 'back-end', 'server-side', 'api', 'microservices'],
    frontend: ['frontend', 'front-end', 'ui', 'react', 'angular'],
    fullstack: ['fullstack', 'full-stack', 'full stack'],
  };

  let matched = 0;
  for (const tok of uniqueTokens) {
    const variants = titleAliases[tok] || [tok];
    const hit = variants.some(v => makeBoundaryRegex(v).test(resumeText));
    if (hit) matched += 1;
  }

  return {
    score: Math.round((matched / uniqueTokens.length) * 100),
  };
}

/** Extract required years of work experience from JD, ignoring education-years lines (e.g. "15 years full time education"). */
function extractRequiredYears(jdText) {
  const lines = String(jdText || '').split(/\r?\n/);
  const found = [];
  const re = /\b(\d{1,2})\s*(?:\+|plus)?\s*(?:-|to|–|—)?\s*(\d{1,2})?\s*(?:\+)?\s*(?:years?|yrs?)\b/gi;

  for (const line of lines) {
    // Skip lines talking about years of schooling/education
    if (/\b(?:education|schooling|academic|full\s*time\s+education|college|university)\b/i.test(line) &&
        !/\b(?:experience|work|software|engineering|industry|professional)\b/i.test(line)) {
      continue;
    }
    let m;
    while ((m = re.exec(line)) !== null) {
      // Check immediate surrounding context for education-only phrase
      const ctx = line.slice(Math.max(0, m.index - 25), Math.min(line.length, m.index + m[0].length + 35));
      if (/\b(?:full[- ]?time\s+education|years?\s+of\s+(?:full[- ]?time\s+)?education|schooling)\b/i.test(ctx)) {
        continue;
      }
      const minY = Number(m[1]);
      const maxY = m[2] ? Number(m[2]) : minY;
      if (minY >= 1 && minY <= 20 && maxY >= minY && maxY <= 25) {
        found.push(minY);
      }
    }
  }

  if (found.length === 0) return null;
  // Prefer the primary requirement (first/typical minimum rather than outliers)
  return Math.max(...found);
}

/** Isolate the Experience section of a resume so Education dates don't inflate years of experience. */
function extractExperienceSlice(resumeText) {
  const text = String(resumeText || '');
  const expHeader = /(?:^|\n)\s*(?:work\s+|professional\s+|relevant\s+)?(?:experience|employment(?:\s+history)?|career\s+history)\s*(?:\n|:|$)/im;
  const startMatch = expHeader.exec(text);
  if (!startMatch) return text;

  const afterExp = text.slice(startMatch.index + startMatch[0].length);
  const nextSection = /(?:^|\n)\s*(?:education|academic\s+background|projects|selected\s+projects|certifications?|publications?|awards?|skills|technical\s+skills|volunteer)\s*(?:\n|:|$)/im;
  const endMatch = nextSection.exec(afterExp);
  return endMatch ? afterExp.slice(0, endMatch.index) : afterExp;
}

function parseMonthIndex(monthStr, fallbackMonth) {
  if (!monthStr) return fallbackMonth;
  const key = monthStr.toLowerCase().replace(/\./g, '').trim();
  if (key in MONTH_MAP) return MONTH_MAP[key];
  const num = Number(key);
  if (num >= 1 && num <= 12) return num - 1;
  return fallbackMonth;
}

/** Sum merged work-experience date intervals into years (rounded to 1 decimal, e.g. 9.6). */
function estimateResumeYears(resumeText) {
  const expText = extractExperienceSlice(resumeText);
  const nowDate = new Date();
  const nowMonths = nowDate.getFullYear() * 12 + nowDate.getMonth();

  const intervals = [];

  // Pattern 1: Month YYYY - Month YYYY | Present  (e.g. "Aug 2021 – Dec 2025", "Jan. 2019 - Present")
  const monthRangeRe = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{4})\s*(?:-|–|—|to)\s*(?:(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{4})|(present|current|now|till\s+date))\b/gi;
  let m;
  while ((m = monthRangeRe.exec(expText)) !== null) {
    const startYear = Number(m[2]);
    const startMonth = parseMonthIndex(m[1], 0);
    const startTotal = startYear * 12 + startMonth;
    const endTotal = m[5]
      ? nowMonths
      : Number(m[4]) * 12 + parseMonthIndex(m[3], 11);
    if (startYear >= 1985 && endTotal >= startTotal && endTotal <= nowMonths + 12) {
      intervals.push([startTotal, Math.min(endTotal, nowMonths) + 1]);
    }
  }

  // Pattern 2: MM/YYYY - MM/YYYY | Present
  const slashRangeRe = /\b(0?[1-9]|1[0-2])\/(\d{4})\s*(?:-|–|—|to)\s*(?:(0?[1-9]|1[0-2])\/(\d{4})|(present|current|now))\b/gi;
  while ((m = slashRangeRe.exec(expText)) !== null) {
    const startTotal = Number(m[2]) * 12 + (Number(m[1]) - 1);
    const endTotal = m[5]
      ? nowMonths
      : Number(m[4]) * 12 + (Number(m[3]) - 1);
    if (Number(m[2]) >= 1985 && endTotal >= startTotal && endTotal <= nowMonths + 12) {
      intervals.push([startTotal, Math.min(endTotal, nowMonths) + 1]);
    }
  }

  // Pattern 3: YYYY - YYYY | Present (only if no month-level ranges were found)
  if (intervals.length === 0) {
    const yearRangeRe = /\b(19\d{2}|20\d{2})\s*(?:-|–|—|to)\s*(19\d{2}|20\d{2}|present|current|now)\b/gi;
    while ((m = yearRangeRe.exec(expText)) !== null) {
      const startYear = Number(m[1]);
      const startTotal = startYear * 12;
      const endTotal = /^(?:present|current|now)$/i.test(m[2])
        ? nowMonths
        : Number(m[2]) * 12 + 6;
      if (startYear >= 1985 && endTotal >= startTotal && endTotal <= nowMonths + 12) {
        intervals.push([startTotal, Math.min(endTotal, nowMonths)]);
      }
    }
  }

  if (intervals.length > 0) {
    intervals.sort((a, b) => a[0] - b[0]);
    const merged = [intervals[0]];
    for (let i = 1; i < intervals.length; i += 1) {
      const prev = merged[merged.length - 1];
      const curr = intervals[i];
      if (curr[0] <= prev[1]) {
        prev[1] = Math.max(prev[1], curr[1]);
      } else {
        merged.push(curr);
      }
    }
    const totalMonths = merged.reduce((sum, [s, e]) => sum + Math.max(0, e - s), 0);
    if (totalMonths > 0) {
      return Number((totalMonths / 12).toFixed(1));
    }
  }

  // Fallback: explicit "X+ years of experience" mention anywhere in resume
  const explicitMatches = [];
  const explicitRe = /\b(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:relevant\s+|professional\s+|industry\s+|software\s+)?experience\b/gi;
  while ((m = explicitRe.exec(String(resumeText || ''))) !== null) {
    const y = Number(m[1]);
    if (y >= 0.5 && y <= 35) explicitMatches.push(y);
  }
  if (explicitMatches.length > 0) {
    return Number(Math.max(...explicitMatches).toFixed(1));
  }

  return null;
}

function scoreExperience(resumeText, jdText) {
  const reqYears = extractRequiredYears(jdText);
  if (!reqYears) return null;

  const estYears = estimateResumeYears(resumeText);
  if (!estYears) {
    return {
      score: 55,
      requiredYears: reqYears,
      estimatedYears: null,
      note: `The job asks for about ${reqYears} years; could not detect experience dates in the resume.`,
    };
  }

  const ratio = estYears >= reqYears ? 1 : Math.max(0.25, estYears / reqYears);
  return {
    score: Math.round(ratio * 100),
    requiredYears: reqYears,
    estimatedYears: estYears,
    note: `The job asks for about ${reqYears} years; the resume shows ${estYears}.`,
  };
}

function scoreReadability(resumeText) {
  const clean = String(resumeText || '').trim();
  if (!clean) return null;

  const foundSections = [];
  for (const sec of SECTION_PATTERNS) {
    if (sec.regex.test(clean)) foundSections.push(sec.label);
  }

  const coreCount = foundSections.filter(
    s => s === 'Experience' || s === 'Skills' || s === 'Education' || s === 'Projects / Research'
  ).length;
  const words = clean.split(/\s+/).filter(Boolean).length;
  const hasContact = /@|\blinkedin\b|\bgithub\b|\+?\d[\d\s()-]{7,}/i.test(clean);

  let score = 0;
  score += Math.min(55, Math.round((coreCount / 3) * 55));
  score += words >= 120 && words <= 3000 ? 35 : words >= 60 ? 25 : 10;
  score += hasContact ? 10 : 0;

  return {
    score: Math.min(100, score),
    wordCount: words,
    foundSections,
  };
}

/** Compute a transparent 0-100 ATS match breakdown modeled on job-radar. */
export function scoreResumeAgainstJd({ resumeText = '', jobTitle = '', jobDescription = '' }) {
  const cleanResume = String(resumeText || '').trim();
  const cleanJd = String(jobDescription || '').trim();

  if (!cleanResume) {
    return {
      score: 0,
      band: 'no-text',
      bandLabel: 'No text',
      summary: 'No extracted resume text available for ATS scoring.',
      subscores: [],
      experienceNote: '',
      found: [],
      missing: [],
      weakRequirements: [],
    };
  }

  const skills = cleanJd ? scoreSkills(cleanResume, cleanJd) : null;
  const coverage = cleanJd ? scoreRequirementCoverage(cleanResume, cleanJd) : null;
  const titleMatch = cleanJd ? scoreRoleTitle(cleanResume, jobTitle) : null;
  const expMatch = cleanJd ? scoreExperience(cleanResume, cleanJd) : null;
  const readability = scoreReadability(cleanResume);

  const subscores = [];
  if (skills) {
    subscores.push({ key: 'skills', label: 'Skills and keywords', score: skills.score, weight: 0.45 });
  }
  if (coverage) {
    subscores.push({ key: 'coverage', label: 'Requirement match', score: coverage.score, weight: 0.25 });
  }
  if (titleMatch) {
    subscores.push({ key: 'title', label: 'Job title', score: titleMatch.score, weight: 0.10 });
  }
  if (expMatch) {
    subscores.push({ key: 'experience', label: 'Years of experience', score: expMatch.score, weight: 0.10 });
  }
  if (readability) {
    subscores.push({ key: 'readability', label: 'Resume readability', score: readability.score, weight: 0.10 });
  }

  const totalWeight = subscores.reduce((sum, s) => sum + s.weight, 0) || 1;
  const rawScore = subscores.reduce((sum, s) => sum + s.weight * s.score, 0) / totalWeight;
  const score = Math.max(0, Math.min(100, Math.round(rawScore)));

  const band = score >= 75 ? 'good' : score >= 50 ? 'fair' : 'low';
  const bandLabel = !cleanJd
    ? 'Structure check'
    : score >= 75
      ? 'Strong match'
      : score >= 50
        ? 'Moderate match'
        : 'Low match';

  return {
    score,
    band,
    bandLabel,
    summary: cleanJd
      ? `Matched ${skills ? skills.matchedCount : 0} of ${skills ? skills.totalCount : 0} skills found in the JD.`
      : 'Paste a job description to compare skills, requirements, job title, and experience.',
    subscores,
    experienceNote: expMatch?.note || '',
    found: skills?.found || [],
    missing: skills?.missing || [],
    weakRequirements: coverage?.weakRequirements || [],
  };
}
