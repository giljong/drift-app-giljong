/** Rules that need no database: these always run. What needs one is in the other files. */
import { expect, it } from "vitest";
import { isAppAddress } from "../src/oidc.js";

it("sends a sign-in back only to the app, on this computer", () => {
  for (const bad of ["https://evil.test/team-login", "http://127.0.0.1:5000@evil.test/team-login", "http://localhost:5000/team-login", "http://127.0.0.1:5000/other"]) expect(isAppAddress(bad)).toBe(false);
  expect(isAppAddress("driftworkspace://team-login")).toBe(true);
});
