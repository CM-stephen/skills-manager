const protectedText = /(\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]+\x60|https?:\/\/[^\s<>]+|\[[^\]\n]+\]\([^\n)]+\)|(?:[\w.-]+\/)+[\w.-]+\.[a-z]{1,8}\b)/gi;
const sentenceBoundary = new Intl.Segmenter("en", { granularity: "sentence" });

const updateWords = new Set((
  "after and auth awaits by cash cashmode checks ci claude closeout codex confirming conflict controls current desktop " +
  "dev failure final green its maintainer merge merged new owns peer phone published replies resolved review search " +
  "tests visual was checked verifying done status pending passed patch ready fixes branch latest pushed"
).split(/\s+/));

function splitUpdateToken(token: string): string {
  if (token.length > 80 || /^[a-f0-9]{4,40}$/i.test(token) || updateWords.has(token.toLowerCase())) return token;

  const parts = new Map<number, string[]>([[token.length, []]]);
  for (let start = token.length - 1; start >= 0; start--) {
    for (let end = Math.min(token.length, start + 40); end > start; end--) {
      const suffix = parts.get(end);
      if (!suffix) continue;
      const word = token.slice(start, end);
      const number = /^\d+$/.test(word) && !/\d/.test(token[start - 1] ?? "") && !/\d/.test(token[end] ?? "");
      const revision = /^(?=[a-f0-9]*\d)[a-f0-9]{4,40}$/i.test(word) && suffix[0] === "CI";
      if (!number && !revision && !updateWords.has(word.toLowerCase())) continue;
      parts.set(start, [word, ...suffix]);
      break;
    }
  }
  return parts.get(0)?.join(" ") ?? token;
}

export function formatAgentMessage(text: string): string {
  const spaced = text.split(protectedText).map((part, index) => index % 2 ? part : part
    .replace(/,(?=[a-z#]|\d+[a-z])/gi, ", ")
    .replace(/;(?=[\w#])/g, "; ")
    .replace(/([.!?])(?=[A-Z][a-z]|\d{3,}(?:[a-z]+|\s|$))/g, "$1 ")
    .replace(/(\b(?:PR|issue|CI|commit|run|queued|checked|passed))(?=\d{2,}\b)/gi, "$1 ")
    .replace(/\b((?:at|await|clean|head|awaiting))(?=[a-f0-9]{4,40}\b)(?=[a-f0-9]*\d)/gi, "$1 ")
    .replace(/\b((?:re-)?(?:inspected|verified|tested|fixed))(?=\d{1,3}(?:final|checks?|tests?|captures?|regressions?|cases?)\b)/gi, "$1 ")
    .replace(/(\b\d{1,3})(?=(?:final|checks?|tests?|captures?|regressions?|cases?)\b)/gi, "$1 ")
    .replace(/\b(Final|Current|Await)(?=CI\b|CI\d)/g, "$1 ")
    .replace(/\b[a-z0-9]{4,80}\b/gi, splitUpdateToken)
    .replace(/(?<=\bcashMode)\+(?=credentialrevision\b)/g, " + ")
    .replace(/\b(PR|CI)(?=[A-Z][a-z])/g, "$1 ")).join("");

  if (spaced.length < 240 || spaced.includes("\n")) return spaced;
  const sentences = [...sentenceBoundary.segment(spaced)].map(({ segment }) => segment.trim());
  const paragraphs: string[] = [];
  for (let index = 0; index < sentences.length; index += 2) {
    paragraphs.push(sentences.slice(index, index + 2).join(" "));
  }
  return paragraphs.join("\n\n");
}
