import { afterEach, describe, expect, it } from "vitest";
import type { PublicUser } from "@opendeck/shared";
import {
  launchBrowser,
  type CdpBrowser,
  type CdpPage,
} from "../helpers/cdp-browser.js";
import { getEnvFlags, WEB_DIST_DIR } from "../helpers/env.js";
import type { HttpClient } from "../helpers/http-client.js";
import { ensureTestServer, type ServerHandle } from "../helpers/server-harness.js";

const PENDING = {
  username: "invite_pending_friend",
  displayName: "Pending Friend",
  password: "pending-friend-password-1",
};
const INVITED = {
  username: "invite_active_friend",
  displayName: "Active Friend",
  password: "active-friend-password-1",
};
const INVITE_CODE = "FRIENDS1";

let browser: CdpBrowser | null = null;
let server: ServerHandle | null = null;

afterEach(async () => {
  await browser?.close().catch(() => undefined);
  browser = null;
  await server?.stop().catch(() => undefined);
  server = null;
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  page: CdpPage,
  expression: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate<boolean>(`Boolean(${expression})`)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

async function text(page: CdpPage, selector: string): Promise<string> {
  return (await page.getTextContent(selector)).trim();
}

async function loginThroughUi(
  page: CdpPage,
  username: string,
  password: string,
): Promise<void> {
  if (
    !(await page.evaluate<boolean>(
      `Boolean(document.querySelector("#auth-username"))`,
    ))
  ) {
    await page.clickByText("Sign in", { exact: true, role: "tab" });
  }
  await page.waitForSelector("#auth-username", 20_000);
  await page.fillSelector("#auth-username", username);
  await page.fillSelector("#auth-password", password);
  await page.clickSelector('[data-testid="auth-submit"]');
  await page.waitForSelector('[data-testid="lobby"]', 20_000);
}

async function registerThroughUi(
  page: CdpPage,
  user: { username: string; displayName: string; password: string },
  inviteCode?: string,
): Promise<void> {
  await page.clickByText("Request access", { exact: true });
  await page.fillSelector("#register-display-name", user.displayName);
  await page.fillSelector("#register-username", user.username);
  await page.fillSelector("#register-password", user.password);
  if (inviteCode) {
    await page.fillSelector("#register-invite", inviteCode);
  }
  await page.clickSelector('[data-testid="auth-submit"]');
}

async function findUser(
  client: HttpClient,
  username: string,
): Promise<PublicUser | undefined> {
  const response = await client.get<{ users: PublicUser[] }>(
    "/api/v1/admin/users",
  );
  expect(response.status, response.text).toBe(200);
  return response.json?.users.find((user) => user.username === username);
}

describe("Tier 4 — Admin invites and admission", () => {
  it(
    "lets an administrator issue an invite, approve a pending player, and sees both join the table",
    async () => {
      server = await ensureTestServer({ env: { WEB_DIST_DIR } });
      const webUrl = getEnvFlags().webUrl ?? server.baseUrl;
      browser = await launchBrowser({ viewport: { width: 1440, height: 1000 } });

      const adminPage = browser;
      await adminPage.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await loginThroughUi(
        adminPage,
        server.adminCredentials.username,
        server.adminCredentials.password,
      );
      await adminPage.clickSelector('[data-testid="nav-admin"]');
      await adminPage.waitForSelector('[data-testid="admin-screen"]', 20_000);

      // Create a one-use, human-readable invite through the panel.
      await adminPage.fillSelector('[data-testid="invite-max-uses"]', "1");
      await adminPage.fillSelector('[data-testid="invite-code"]', INVITE_CODE);
      await adminPage.clickSelector('[data-testid="create-invite"]');
      await waitFor(
        adminPage,
        `Array.from(document.querySelectorAll('[data-testid="invite-row-code"]')).some((el) => el.textContent.trim() === ${JSON.stringify(INVITE_CODE)})`,
      );
      expect(
        await adminPage.evaluate<string[]>(
          `Array.from(document.querySelectorAll('[data-testid="invite-row"]')).map((row) => row.textContent)`,
        ),
      ).toEqual([expect.stringContaining("0/1 uses · no expiry")]);
      expect(
        await text(
          adminPage,
          '[data-testid="invite-row"] [data-testid="invite-status"]',
        ),
      ).toBe("Open");

      // A browser user asks for access without an invite and waits.
      const pendingPage = await browser.newIncognitoPage();
      await pendingPage.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await registerThroughUi(pendingPage, PENDING);
      await pendingPage.waitForSelector('[data-testid="pending-panel"]', 20_000);
      expect(await text(pendingPage, '[data-testid="pending-panel"]')).toContain(
        "Awaiting approval",
      );

      // The administrator sees the request and approves it from the panel.
      await adminPage.clickSelector('[data-testid="refresh-admin"]');
      await adminPage.waitForSelector('[data-testid="pending-user-row"]', 20_000);
      expect(await text(adminPage, '[data-testid="pending-user-row"]')).toContain(
        PENDING.displayName,
      );
      await adminPage.clickSelector(
        '[data-testid="pending-user-row"] [data-testid="approve-user"]',
      );
      await adminPage.waitForSelector('[data-testid="no-pending-users"]', 20_000);

      const adminClient = await server.loginAdmin();
      const approved = await findUser(adminClient, PENDING.username);
      expect(approved?.status).toBe("active");

      // The approved player can now sign in with the same credentials.
      await pendingPage.clickByText("Back to sign in", { exact: true });
      await loginThroughUi(pendingPage, PENDING.username, PENDING.password);
      expect(await pendingPage.evaluate<boolean>(`Boolean(document.querySelector('[data-testid="nav-admin"]'))`)).toBe(false);

      // The invite seats a second friend immediately, without approval.
      const invitedPage = await browser.newIncognitoPage();
      await invitedPage.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await registerThroughUi(invitedPage, INVITED, INVITE_CODE);
      await invitedPage.waitForSelector('[data-testid="lobby"]', 20_000);

      const invited = await findUser(adminClient, INVITED.username);
      expect(invited?.status).toBe("active");
      expect(await invitedPage.evaluate<boolean>(`Boolean(document.querySelector('[data-testid="nav-admin"]'))`)).toBe(false);

      // The invite status reflects the use, and both humans are in the house list.
      await adminPage.clickSelector('[data-testid="refresh-admin"]');
      await adminPage.waitForSelector('[data-testid="admin-screen"]', 20_000);
      await waitFor(
        adminPage,
        `document.querySelector('[data-testid="invite-status"]')?.textContent.trim() === "Used up"`,
      );
      expect(
        await text(
          adminPage,
          '[data-testid="invite-row"] [data-testid="invite-status"]',
        ),
      ).toBe("Used up");
      const userRows = await adminPage.evaluate<string[]>(
        `Array.from(document.querySelectorAll('[data-testid="user-row"][data-user-status="active"]')).map((row) => row.textContent)`,
      );
      expect(userRows.some((row) => row.includes(PENDING.displayName))).toBe(true);
      expect(userRows.some((row) => row.includes(INVITED.displayName))).toBe(true);
    },
    120_000,
  );
});
