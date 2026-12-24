// 스프라이트·포켓몬 이름 조회. 렌더러 CSP 가 원격 이미지를 막으므로 메인 프로세스가 받아 data URL 로 넘긴다.
import { spriteURL, collectNames, resolveName } from "./pokeapi";
import { isMega } from "./mega";

export function createAssets(api: any, fetchFn: typeof globalThis.fetch = globalThis.fetch) {
  async function speciesName(speciesID: number): Promise<string | null> {
    try {
      const sp = await api.species(speciesID);
      const names = collectNames(sp.names);
      return resolveName(names, "ko") ?? resolveName(names, "en");
    } catch {
      return null;
    }
  }

  async function sprite(speciesID: number, shiny = false, back = false): Promise<string | null> {
    const url = spriteURL(speciesID, { shiny: !!shiny, back: !!back, isMega: isMega(speciesID) });
    if (!url) return null;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") || "image/png";
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  }

  return { speciesName, sprite };
}
