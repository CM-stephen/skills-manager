const referencePattern = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/([1-9]\d*)/i;

export function inspectableReference(url: string) {
  const match = referencePattern.exec(url);
  return match && (!url[match[0].length] || /[/?#]/.test(url[match[0].length]))
    ? { url: match[0], label: (match[1] === "pull" ? "PR" : "Issue") + " #" + match[2] }
    : null;
}
