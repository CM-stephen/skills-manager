import { useEffect, useRef, useState } from "react";
import { ArrowUp, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CHAT_AGENTS, DRAFT_LIMIT, type useAgentChat } from "../hooks/useAgentChat";
import { cn } from "../utils";

interface AgentChatProps {
  chat: ReturnType<typeof useAgentChat>;
}

export function AgentChat({ chat }: AgentChatProps) {
  const { t } = useTranslation();
  const [confirmReset, setConfirmReset] = useState(false);
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const { agent, setAgent, draft, setDraft, messages, pending, error, canSend, send, reset } = chat;
  const visibleMessages = pending?.message ? [...messages, pending.message] : messages;

  useEffect(() => {
    const scroller = transcript.current;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [messages, pending]);

  return (
    <section className="app-page mx-auto w-full max-w-[820px]">
      <div className="app-page-header flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="app-page-title">{t("agentChat.title")}</h1>
          <p className="app-page-subtitle">{t("agentChat.description")}</p>
        </div>
        {(messages.length > 0 || draft.trim()) && (
          <button
            type="button"
            className="app-button-secondary focus-visible:ring-2 focus-visible:ring-accent"
            disabled={Boolean(pending)}
            onClick={() => setConfirmReset(true)}
          >
            <Plus className="size-4" aria-hidden="true" />
            {t("agentChat.newConversation")}
          </button>
        )}
      </div>

      <div className="app-panel overflow-hidden">
        <div
          ref={transcript}
          role="log"
          aria-label={t("agentChat.transcript")}
          className="max-h-[52dvh] overflow-y-auto px-5 py-4"
        >
          {visibleMessages.length === 0 ? (
            <div className="py-2">
              <h2 className="text-[14px] font-semibold text-primary">{t("agentChat.emptyTitle")}</h2>
              <p className="mt-1 max-w-[65ch] text-[13px] leading-5 text-muted">{t("agentChat.emptyText")}</p>
            </div>
          ) : (
            <ol className="divide-y divide-border-subtle">
              {visibleMessages.map((message, index) => (
                <li key={index} className="py-3 first:pt-0 last:pb-0">
                  <p className="mb-1 text-[12px] font-semibold text-primary">
                    {message.speaker === "user" ? t("agentChat.you") : CHAT_AGENTS[message.speaker]}
                  </p>
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-secondary">{message.text}</p>
                </li>
              ))}
            </ol>
          )}
          {pending && (
            <p role="status" className="mt-3 text-[13px] text-muted">
              {t("agentChat.waiting", { agent: CHAT_AGENTS[pending.agent] })}
            </p>
          )}
        </div>

        <form
          className="space-y-3 border-t border-border-subtle bg-bg-secondary p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <label className="sr-only" htmlFor="agent-chat-draft">{t("agentChat.message")}</label>
          <textarea
            id="agent-chat-draft"
            ref={composer}
            className="app-input block min-h-20 w-full resize-y py-2.5 leading-5 focus-visible:ring-2 focus-visible:ring-accent"
            value={pending ? "" : draft}
            rows={3}
            maxLength={DRAFT_LIMIT}
            readOnly={Boolean(pending)}
            placeholder={t("agentChat.message")}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                void send();
              }
            }}
          />
          {error && <p role="alert" className="break-words text-[13px] text-red-700 dark:text-red-300">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="app-segmented" role="group" aria-label={t("agentChat.chooseAgent")}>
              {(["codex", "claude"] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={agent === choice}
                  disabled={Boolean(pending)}
                  onClick={() => setAgent(choice)}
                  className={cn(
                    "app-segmented-button focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed",
                    agent === choice && "app-segmented-button-active",
                  )}
                >
                  {CHAT_AGENTS[choice]}
                </button>
              ))}
            </div>
            <button
              type="submit"
              className="app-button-primary focus-visible:ring-2 focus-visible:ring-accent"
              disabled={!canSend}
            >
              <ArrowUp className="size-4" aria-hidden="true" />
              {t(draft.trim() || !messages.length ? "agentChat.ask" : "agentChat.reply", { agent: CHAT_AGENTS[agent] })}
            </button>
          </div>
          <p className="text-[12px] leading-4 text-muted">{t("agentChat.sharing")}</p>
        </form>
      </div>
      <ConfirmDialog
        open={confirmReset}
        title={t("agentChat.newConversation")}
        message={t("agentChat.resetMessage")}
        confirmLabel={t("agentChat.newConversation")}
        onClose={() => setConfirmReset(false)}
        onConfirm={async () => {
          reset();
          composer.current?.focus();
        }}
      />
    </section>
  );
}
