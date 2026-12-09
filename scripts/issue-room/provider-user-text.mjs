const leadingMention = /^\s*@([a-z][a-z0-9-]*)(?=$|[\s,:])[\s,:]*/i;

export function providerUserText(message, actor) {
  if (message.from !== "you") {
    return "Agent handoff from @" + message.from + " in Skills Manager (message #" + message.seq + ").\n"
      + (message.issueUrl ? "Ticket: " + message.issueUrl + "\n" : "") + "\n" + message.text;
  }
  const recipients = new Set([actor, ...[message.to].flat()].filter(Boolean));
  let text = message.text;
  for (let prefix = text.match(leadingMention); prefix && recipients.has(prefix[1].toLowerCase()); prefix = text.match(leadingMention)) {
    text = text.slice(prefix[0].length);
  }
  return text.trim() ? text : message.text;
}
