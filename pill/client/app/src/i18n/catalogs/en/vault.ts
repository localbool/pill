// The few words of a vault or a card's share that the first screen may have to say, before the form or Settings come:
// `secret-form/early.ts` says them. The form's own are `secretForm`.
import { english } from "../../english";

export const vault = english("vault", {
  // What the first screen may have to say of a vault or a card's share, before their screens come.
  "problem.atLeast": "At least {n} characters",
  "problem.atMost": "At most {n} characters",
  "problem.onlySpaces": "Not only spaces",
  "refusal.noTries": "No tries left",
  "refusal.wrongKey": "Wrong recovery key",
  "refusal.wrongPassword": "Wrong password",
  "refusal.waitSeconds": "Too many tries. Try again in {n} s",
  "refusal.waitMinute": "Too many tries. Try again in a minute",
  "refusal.inApp": "Unlock it in Inbox",
  "refusal.off": "Vault password is off",
  "refusal.changed": "This request changed",
  "card.website": "Website",
  "card.video": "Video",
  "card.image": "Image",
  "card.report": "Report",
  "card.deliverable": "Deliverable",
  "card.data": "Data",
  "card.price": "Price",
  "card.stat": "Stat",
  "card.compare": "Compare",
  "card.list": "List",
  "card.timeline": "Timeline",
  "card.breakdown": "Breakdown",
});
