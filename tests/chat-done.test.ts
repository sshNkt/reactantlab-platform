import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CallAiParams } from "@/lib/ai/call-ai";
import { dashboardCopy } from "@/lib/copy";
import { sendChatMessage, type SendDeps } from "@/lib/chat/send";
import type { ChatStore, ChatTicket } from "@/lib/chat/store";

vi.mock("@/app/app/ticket/actions", () => ({ sendKaiMessageAction: vi.fn() }));
vi.mock("server-only", () => ({}));

const TR = "11111111-1111-4111-8111-111111111111";
const DONE: ChatTicket = {
  id: TR,
  userId: "u1",
  sprintRunId: "sr1",
  status: "done",
  code: "SLOT-101",
  title: "T",
  description: "D",
  criteria: [],
  regressions: [],
};

describe("chat on a Done ticket", () => {
  it("refuses the message before any call or reservation", async () => {
    const calls: CallAiParams[] = [];
    const store = {
      getTicket: async () => DONE,
      hasChatInFlight: vi.fn(),
      getKaiVoice: vi.fn(),
      listHistory: vi.fn(),
      addExchange: vi.fn(),
    } as unknown as ChatStore;
    const deps: SendDeps = {
      store,
      call: async (p) => (calls.push(p), { kind: "error" } as never),
      enabled: () => true,
      log: { error: vi.fn() },
    };
    expect(
      await sendChatMessage(deps, {
        userId: "u1",
        ticketRunId: TR,
        text: "hi",
      }),
    ).toEqual({ status: "closed" });
    expect(calls).toHaveLength(0);
    expect(store.hasChatInFlight).not.toHaveBeenCalled();
    expect(store.addExchange).not.toHaveBeenCalled();
  });

  it("renders history read-only: text, no field, no button", async () => {
    const { KaiChat } = await import("@/components/dashboard/ticket/kai-chat");
    const html = renderToStaticMarkup(
      createElement(KaiChat, {
        ticketRunId: TR,
        closed: true,
        initial: {
          messages: [{ id: "0", role: "kai", text: "Old answer" }],
          messagesLeft: 3,
        },
      }),
    );
    expect(html).toContain("Old answer");
    expect(html).toContain(dashboardCopy.ticket.chatClosed);
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain('type="submit"');
    expect(html).not.toContain(dashboardCopy.ticket.messagesLeft);
  });

  it("still renders the field on an open ticket", async () => {
    const { KaiChat } = await import("@/components/dashboard/ticket/kai-chat");
    const html = renderToStaticMarkup(
      createElement(KaiChat, {
        ticketRunId: TR,
        initial: { messages: [], messagesLeft: 3 },
      }),
    );
    expect(html).toContain("<textarea");
    expect(html).not.toContain(dashboardCopy.ticket.chatClosed);
  });
});
