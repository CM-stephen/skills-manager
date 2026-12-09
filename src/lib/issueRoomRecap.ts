const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const outcome = /\b(fix(?:ed|es)?|add(?:ed|s)?|ship(?:ped)?|merged|pass(?:ed|es)?|fail(?:ed|s)?|block(?:ed|er)?|review(?:ed)?|tests?|CI|verified|pending|waiting)\b/i;

export function recapBullets(text: string): string[] {
  const sentences = text.split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:#{1,6}|[-*•]|\d+[.)])\s+/, ""))
    .filter(Boolean)
    .flatMap((line) => [...segmenter.segment(line)].map(({ segment }) => segment.trim()))
    .filter(Boolean);
  const relevant = sentences.filter((sentence) => outcome.test(sentence));
  return [...new Set([...relevant, ...sentences])].slice(0, 2).map((sentence) => {
    if (sentence.length <= 195) return sentence;
    const boundary = sentence.lastIndexOf(" ", 192);
    return boundary > 0 ? sentence.slice(0, boundary).trimEnd() + "…" : sentence;
  });
}
