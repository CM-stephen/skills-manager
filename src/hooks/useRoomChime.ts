import { useEffect, useRef } from "react";

export function useRoomChime(messages: ReadonlyArray<{ from: string; seq: number }> | undefined, audioWindow = window) {
  const audio = useRef<AudioContext | null>(null);
  const latestAgentMessage = useRef<number | null>(null);

  useEffect(() => {
    if (typeof audioWindow.AudioContext === "undefined") return;

    function enableAudio(event: Event) {
      if (!event.isTrusted) return;
      try {
        const context = audio.current ?? new audioWindow.AudioContext();
        audio.current = context;
        if (context.state === "suspended") void context.resume().catch(() => {});
      } catch {
        // The chat still works if the browser cannot provide audio.
      }
    }

    audioWindow.addEventListener("click", enableAudio, true);
    audioWindow.addEventListener("keydown", enableAudio, true);
    return () => {
      audioWindow.removeEventListener("click", enableAudio, true);
      audioWindow.removeEventListener("keydown", enableAudio, true);
      if (audio.current) void audio.current.close().catch(() => {});
      audio.current = null;
    };
  }, [audioWindow]);

  useEffect(() => {
    if (!messages) return;
    const last = messages.reduce((seq, message) => message.from === "you" ? seq : Math.max(seq, message.seq), 0);
    const previous = latestAgentMessage.current;
    latestAgentMessage.current = Math.max(last, previous ?? 0);

    const context = audio.current;
    if (previous === null || last <= previous || context?.state !== "running") return;

    const start = context.currentTime;
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.frequency.value = 740;
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.035, start + 0.015);
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
    tone.connect(volume);
    volume.connect(context.destination);
    tone.onended = () => { tone.disconnect(); volume.disconnect(); };
    tone.start(start);
    tone.stop(start + 0.15);
  }, [messages]);
}
