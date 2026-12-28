import { getLocale, t } from "./i18n.js";

const labels = {
  hint: ["제공사를 선택한 뒤 모델을 조회하거나 ID를 직접 입력하세요.", "Choose a provider and fetch its models or enter a model ID."],
  chat: ["Chat Completions · OpenCode (추천)", "Chat Completions · OpenCode (recommended)"],
  custom: ["사용자 주소", "Custom endpoint"],
  advanced: ["고급 · 주소, 프로토콜, 인증, 요금과 한도", "Advanced · endpoint, protocol, authentication, prices and limit"],
  base: ["호출 경로 앞까지 입력하세요", "Enter the address before"],
  model: ["모델 검색 또는 ID 직접 입력", "Search models or enter an ID"],
  refresh: ["모델 목록 새로고침", "Refresh models"],
  loading: ["조회 중…", "Loading…"],
  empty: ["목록이 비어 있습니다. 모델 ID를 직접 입력하세요.", "No models returned. Enter an ID manually."],
  count: ["조회한 모델 수", "Models returned"],
  favorite: ["즐겨찾기", "Favorites"],
  recent: ["최근 사용", "Recent"],
  advancedPrice: ["단가는 직접 입력한 추정값입니다. 월 한도에는 입력과 출력 단가가 필요하며 제공사가 보고한 사용량만 집계됩니다.", "Prices are your estimates. A monthly limit requires input and output prices and counts only usage the provider reports."],
  consent: ["응답·스트리밍·도구·이미지 확인을 위해 최대 3회 모델을 호출하며 요금이 발생할 수 있음에 동의합니다.", "I agree to up to three potentially billable calls to check replies, streaming, tools and images."],
  reply: ["응답", "Reply"],
  passed: ["연결 테스트 통과", "Connection checks passed"],
  limits: ["테스트로는 실제 업무 완료나 실행 환경을 보장할 수 없습니다.", "These checks do not verify the local runner or task completion."],
  auth: ["인증 실패 · 키와 접근 권한을 확인하세요.", "Authentication failed. Check your key and access."],
  network: ["연결 실패 · 주소와 네트워크를 확인하세요.", "Connection failed. Check the address and network."],
  billing: ["제공사 잔액을 확인하세요.", "Check your provider balance."],
  rate: ["호출 한도에 도달했습니다.", "Rate limit reached."],
  redirect: ["리디렉션 차단 · 주소를 확인하세요.", "Redirect blocked. Check the address."],
  format: ["모델 목록 형식을 읽을 수 없습니다.", "Unrecognized model list."],
  invalid: ["모델 ID와 사용 권한을 확인하세요.", "Check the model ID and access."],
  response: ["예상한 응답을 받지 못했습니다.", "Unexpected model reply."],
  stream: ["스트리밍을 확인하지 못했습니다.", "Streaming was not verified."],
  tools: ["유효한 도구 호출을 확인하지 못했습니다.", "No valid tool call received."],
  budget: ["월 한도에 도달했습니다.", "Monthly limit reached."],
  prices: ["입력과 출력 단가를 모두 입력하세요.", "Enter both input and output prices."],
  remove: ["연결을 삭제할까요?", "Remove this connection?"],
} as const;

export function providerText(name: keyof typeof labels): string {
  return labels[name][getLocale() === "ko" ? 0 : 1];
}

export function providerError(error: string): string {
  if (error === "no_key") return t("task.ai.state.no_key");
  if (error === "model") return providerText("invalid");
  if (error === "key_again" || error === "bad_address") return t("task.ai.error." + error);
  if (Object.hasOwn(labels, error)) return providerText(error as keyof typeof labels);
  const status = /^HTTP (\d{3})/.exec(error)?.[1];
  if (status === "401" || status === "403") return providerText("auth");
  return status ? "HTTP " + status : providerText("response");
}
