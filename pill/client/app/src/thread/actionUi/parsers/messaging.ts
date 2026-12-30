// A message sent: an email as its subject and words, a text as the bubble it is. Delivered is said only where the answer
// said it; a call that merely returned was Sent.

import type { ActionPresentation, Status } from "../types";
import { say } from "../words";
import { bag, flagOf, isSayable, jsonOf, trimOf, word } from "./universal";
import type { Call } from "./universal";

type Shown = Omit<ActionPresentation, "raw">;

/** `Maya Lindqvist <maya@northwind.example>` as a name and an address, as the node reads it (`person`, `row_hint.rs`); an address alone, or several people, is both. */
export function person(said: string): { name: string; address: string } {
  const whole = said.trim();
  const at = whole.indexOf("<");
  const address = at >= 0 && whole.endsWith(">") && whole.indexOf("<", at + 1) < 0 ? whole.slice(at + 1, -1).trim() : "";
  if (!address) return { name: whole, address: whole };
  return { name: trimOf(whole.slice(0, at).trim(), '"', true).trim() || address, address };
}

/** An email as its program was given it: headers, a blank line, its words. */
export function readMail(raw: string): { to: string; cc: string; subject: string; body: string } | null {
  const text = raw.replace(/\r\n/g, "\n");
  const cut = text.indexOf("\n\n");
  if (cut < 0) return null;
  const head = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, "im").exec(text.slice(0, cut))?.[1]?.trim() ?? "";
  const to = head("To");
  return to ? { to, cc: head("Cc"), subject: head("Subject"), body: text.slice(cut + 2).trim() } : null;
}

/**
 * Who it went to, on the folded line: their name alone. A bare number or address is said only in the opened drawer, as
 * the node's own label never says one (`action_label.rs`, "never says what it is given").
 */
const named = (to: { name: string; address: string }): ActionPresentation["chip"] => ((to.name !== to.address || !/[+@\d]/.test(to.name)) && isSayable(to.name) && !/\d{3,}|=\?|:\/\//.test(to.name) ? { target: to.name } : null);

const said = (output: string): Status => {
  const b = bag(jsonOf(output));
  const status = word(b?.status) || word(bag(b?.output)?.status) || output;
  return /\bdelivered\b/i.test(status) ? "delivered" : "sent";
};

export function message(call: Call, output: string, state: string): Shown | null {
  const status = state === "done" ? said(output) : undefined;
  if (call.kind === "cli") {
    const verb = call.words.slice(0, 2).join(" ");
    if (call.integration === "emails" && /^(?:message|template) (?:send|write)$/.test(verb)) {
      const mail = readMail(call.words[2] ?? "");
      if (!mail) return null;
      const to = person(mail.to);
      return { chip: named(to), subject: null, person: to, facts: mail.cc ? [{ k: say("thread.native.fact.cc"), v: person(mail.cc).name }] : [], status, sections: [{ kind: "mail", subject: mail.subject, body: mail.body }] };
    }
    const to = flagOf(call, "to");
    const body = flagOf(call, "text") || flagOf(call, "message");
    if (call.words[0] !== "send" || !to || !body) return null;
    return { chip: named(person(to)), subject: null, person: person(to), facts: [], sections: [{ kind: "bubble", body, ...(status ? { said: status } : {}) }] };
  }
  if (call.tool !== "channel_send") return null;
  const to = word(call.args.to) || word(call.args.channel);
  const many = Array.isArray(call.args.messages) ? call.args.messages.map(word) : [word(call.args.text) || word(call.args.message)];
  const body = many.filter(Boolean).join("\n\n");
  if (!body) return null;
  return { chip: to ? named(person(to)) : null, subject: null, ...(to ? { person: person(to) } : {}), facts: [], sections: [{ kind: "bubble", body, ...(status ? { said: status } : {}) }] };
}
