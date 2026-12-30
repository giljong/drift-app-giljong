import { defineConfig } from "vitepress";

export default defineConfig({
  lang: "ko-KR",
  title: "Drift 가이드",
  description: "보드 위에 터미널과 Claude Code 세션을 펼쳐 두고 같이 일하는 방법",
  base: "/drift-app/guide/",
  outDir: "../docs/guide",
  cleanUrls: true,
  appearance: "force-dark",
  head: [["link", { rel: "icon", href: "/drift-app/guide/logo.png" }]],
  themeConfig: {
    logo: "/logo.png",
    nav: [
      { text: "다운로드", link: "https://github.com/doob9p/drift-app/releases/latest" },
      { text: "홈", link: "https://doob9p.github.io/drift-app/" },
    ],
    sidebar: [
      { text: "시작하기", link: "/" },
      { text: "보드와 셸", link: "/board" },
      { text: "Claude Code 카드", link: "/claude" },
      { text: "PDF 카드", link: "/pdf" },
      { text: "Git 서랍", link: "/git" },
      { text: "Claude가 쓰는 도구", link: "/claude-tools" },
      { text: "자동화", link: "/automations" },
      { text: "팀 수신함", link: "/inbox" },
      { text: "메모", link: "/memo" },
      { text: "실행 환경", link: "/hosts" },
      { text: "설정과 업데이트", link: "/settings" },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/doob9p/drift-app" }],
    search: { provider: "local" },
    outline: { label: "이 페이지" },
    docFooter: { prev: "이전", next: "다음" },
  },
});
