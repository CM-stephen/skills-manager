import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type ChatAgent = "codex" | "claude";

type ChatMessage = {
  speaker: ChatAgent | "user";
  text: string;
};

type Turn = {
  agent: ChatAgent;
  message: ChatMessage | null;
};

export const CHAT_AGENTS = { codex: "Codex", claude: "Claude" } as const;
export const DRAFT_LIMIT = 6_000;

export function useAgentChat() {
  const [agent, setAgent] = useState<ChatAgent>("codex");
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pending, setPending] = useState<Turn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const lastMessage = messages.at(-1);
  const canSend = !pending && (Boolean(draft.trim()) || Boolean(lastMessage && lastMessage.speaker !== agent));

  async function send() {
    if (!canSend || running.current) return;
    const text = draft.trim();
    const message: ChatMessage | null = text ? { speaker: "user", text } : null;
    const transcript = message ? [...messages, message] : messages;
    running.current = true;
    setPending({ agent, message });
    setError(null);
    try {
      const reply = await invoke<string>("run_agent_chat_turn", { agent, messages: transcript });
      setMessages([...transcript, { speaker: agent, text: reply }]);
      setDraft("");
      setAgent(agent === "codex" ? "claude" : "codex");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      running.current = false;
      setPending(null);
    }
  }

  function reset() {
    if (running.current) return;
    setAgent("codex");
    setMessages([]);
    setDraft("");
    setError(null);
  }

  return { agent, setAgent, draft, setDraft, messages, pending, error, canSend, send, reset };
}
