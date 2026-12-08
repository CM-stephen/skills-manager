export type RoomRecipient = string | string[];
export type RoomParticipantName = { actor: string; name: string };

const defaults = [{ actor: "codex", name: "Codex" }, { actor: "claude", name: "Claude" }];

export function mentionedRoomRecipient(
  text: string,
  participants: RoomParticipantName[] = defaults,
): RoomRecipient | null {
  const words = text.replace(/https?:\/\/[^\s]+/gi, "");
  const names = participants.filter(({ actor }) => actor !== "you");
  const known = new Set(names.map(({ actor }) => actor));
  const tagged = [...new Set(Array.from(words.matchAll(/(?<![\w@])@([a-z][a-z0-9-]*)(?![\w-])/gi), ([, name]) => name.toLowerCase()))];
  if (tagged.some((name) => !known.has(name))) return null;
  if (tagged.length) return tagged.length === 1 ? tagged[0] : tagged;

  const opening = words.trimStart().replace(/^hey\s+/i, "").toLowerCase();
  const aliases = names.flatMap(({ actor, name }) => [{ alias: actor, actor }, { alias: name.toLowerCase(), actor }]);
  const address = aliases.sort((a, b) => b.alias.length - a.alias.length).find(({ alias }) => {
    const tail = opening.slice(alias.length);
    return opening.startsWith(alias) && (!tail || /^[\s,:.!?]/.test(tail));
  });
  if (address) return address.actor;

  const plain = [...new Set(names.filter(({ actor, name }) => {
    return [actor, name.toLowerCase()].some((alias) => {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp("(?<![\\w@-])" + escaped + "(?![\\w-])", "i").test(words);
    });
  }).map(({ actor }) => actor))];
  return plain.length === 1 ? plain[0] : null;
}

export function unknownRoomMention(text: string, participants: RoomParticipantName[]) {
  const words = text.replace(/https?:\/\/[^\s]+/gi, "");
  const known = new Set(participants.filter(({ actor }) => actor !== "you").map(({ actor }) => actor));
  return Array.from(words.matchAll(/(?<![\w@])@([a-z][a-z0-9-]*)(?![\w-])/gi), ([, name]) => name.toLowerCase())
    .find((name) => !known.has(name));
}
