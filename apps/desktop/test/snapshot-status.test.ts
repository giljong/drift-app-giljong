import { expect, it } from "vitest";
import { snapshotStatus } from "../electron/tasks/git-tree";

it("한 번의 조회로 분리된 HEAD와 변경·이름 변경·충돌·미추적 경로를 읽는다", () => {
  const head = "f".repeat(40);
  const v = snapshotStatus(["# branch.oid " + head, "# branch.head (detached)",
    "1 .M N... a b c d e  수정 파일", "2 R. N... a b c d e R100 새 이름", "원본 경로",
    "u UU N... a b c d e f g 충돌 파일", "? a\nb", "? nested/", ""].join("\0"));
  expect(v).toEqual({ head, branch: "", cut: false, names: new Set([" 수정 파일", "새 이름", "원본 경로", "충돌 파일", "a\nb"]) });
});
it("첫 커밋 이전과 해석할 수 없는 기록을 구별한다", () => {
  const raw = "# branch.oid (initial)\0# branch.head main\0";
  expect(snapshotStatus(raw)).toMatchObject({ head: "", branch: "main" });
  expect(snapshotStatus(raw + "2 R. N... a b c d e R100 새 이름\0")).toBeNull();
  expect(snapshotStatus(raw + "3 unknown\0")).toBeNull();
});
