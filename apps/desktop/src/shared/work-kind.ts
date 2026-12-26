/**
 * What kind of work a task is. Four kinds, not one per profession: they differ
 * only in how the AI is told to work and in what a reviewer looks for. Picked by
 * plain code from the request; the user can change it.
 */
export type WorkKind = "dev" | "plan" | "research" | "document";
export const WORK_KINDS: readonly WorkKind[] = ["dev", "plan", "research", "document"];

const DEV_RE =
  /버그|코드|함수|컴포넌트|리팩|테스트\s*(코드|케이스)|배포|빌드|커밋|브랜치|화면.{0,6}(구현|수정|개발)|(기능|앱|웹|웹사이트|서버|프로그램|스크립트).{0,8}(구현|개발|추가|수정|만들)|\bAPI\b|\b(bug|refactor|implement|function|component|unit test|build|deploy|commit|endpoint|typescript|python|css|sql|repo)\b/i;
/** A source file by its name. `Next.js` and the like are products. */
const SOURCE_RE = /(?<![\w.])(?!(?:node|next|nuxt|vue|react|express|nest|three|d3|chart|electron|ember|backbone|discord)\.js\b)[\w./-]*\w\.(?:[cm]?[jt]sx?|py|kt|java|go|rs|rb|php|swift|cpp|cs|s?css|vue|svelte|sh|sql)(?![\w.-])/i;
const RESEARCH_RE =
  /조사|분석|비교|리서치|시장|경쟁사|통계|추이|데이터|엑셀|스프레드시트|원인\s*파악|집계|\b(research|analy[sz]e|analysis|compare|comparison|survey|benchmark|market|dataset|spreadsheet|excel|csv)\b/i;
const PLAN_RE =
  /기획|제안서?|전략|로드맵|일정|요구사항|시나리오|캠페인|마케팅|아이디어|계획|\b(plan|proposal|strategy|roadmap|requirements?|campaign|marketing|brainstorm|pitch)\b/i;
const DOCUMENT_RE =
  /보고서|문서|요약|정리|회의록|발표|슬라이드|프레젠테이션|메일|공지|번역|교정|작성|매뉴얼|\b(report|document|summar\w+|minutes|slides?|presentation|deck|email|translate|proofread|write|draft|manual)\b/i;

const DATA_FILE_RE = /\.(xlsx?|xlsm|csv|tsv)$/i;
/** Files a person reads, as opposed to source code. */
export const DOCUMENT_FILE_RE = /\.(md|markdown|txt|rtf|docx?|xlsx?|xlsm|csv|tsv|pptx?|pdf|html?|odt|ods|odp|png|jpe?g|webp|svg)$/i;
export const isDocumentFile = (p: string): boolean => DOCUMENT_FILE_RE.test(p);

/** `code`: the folder holds a git repository or a known project file. */
export function detectKind(goal: string, ctx: { code: boolean; attachments?: string[] }): WorkKind {
  const files = ctx.attachments ?? [];
  if (DEV_RE.test(goal) || SOURCE_RE.test(goal)) return "dev";
  if (PLAN_RE.test(goal)) return "plan";
  if (RESEARCH_RE.test(goal) || (files.some((f) => DATA_FILE_RE.test(f)) && !DOCUMENT_RE.test(goal))) {
    // "Analyse why the login fails" in a repository is about its code.
    return ctx.code && !files.length ? "dev" : "research";
  }
  if (ctx.code && !files.length) return "dev";
  return "document";
}

/** How to go about it. Read by the lead only. */
export const KIND_METHOD: Record<Exclude<WorkKind, "dev">, string[]> = {
  plan: [
    "This is planning work. Name the goal, who it is for, constraints and what is still open, then give concrete steps, owners or dates only where the material supports them.",
    "Mark every assumption as one. Offer an alternative only where the choice really matters.",
  ],
  research: [
    "This is research or analysis. Every figure and claim needs its source (file and place, or URL and date); keep fact, estimate and opinion apart.",
    "Calculate from the data itself, check totals and units, and say what the data cannot answer.",
  ],
  document: [
    "This is document work. Fit it to its readers: the point first, then what they need to act on it. Do not add facts the material does not contain.",
    "Keep names, numbers and terms exactly as in the source.",
  ],
};

export const DOC_RULES: string[] = [
  "Put the result in files the user can open (Word, Excel, PowerPoint, PDF or Markdown: whichever was asked for or fits). Write the text as Markdown, CSV or HTML first and turn it into the final format with doc_make. Read office files and PDFs with doc_read. List the final files under `artifacts`, not the drafts.",
  "The user may not be a developer: no jargon, commands or paths in what they read, except file names.",
  "Never change or overwrite the user's original files; write new ones next to them.",
];

/** What a reviewer checks. */
export const KIND_REVIEW: Record<WorkKind, string[]> = {
  dev: ["Is the text correct against the code and complete for its reader?"],
  plan: [
    "Does it reach the stated goal within the stated constraints?",
    "Are steps, responsibilities, dates and costs consistent with each other and realistic?",
    "Are assumptions, risks and open decisions named instead of hidden?",
  ],
  research: [
    "Recalculate the key figures from the original data. Do totals, units, periods and percentages agree everywhere?",
    "Does each claim have a source that really says it? Open the sources you can reach.",
    "Do the conclusions follow, and are limits of the data stated?",
  ],
  document: [
    "Compare it with the source material: nothing invented, nothing important missing, names and numbers unchanged.",
    "Is it right for its readers: structure, tone, length, no leftovers, placeholders or broken formatting?",
  ],
};
