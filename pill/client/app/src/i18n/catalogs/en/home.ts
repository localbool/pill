import { english } from "../../english";

export const home = english("home", {
  // Pairing with a hub, and the relay's question before it.
  // Where a pairing link is made.
  // Scanning a pairing code.
  // The sign-in page.
  // Why a pairing link or an address did not work. A heading takes the first sentence, the line under it the rest.
  "fault.unreachable": "No answer. Check that Pill is open on your other device.",
  "fault.invalid": "That isn't a pairing link.",
  "fault.badLink": "Part of the link is missing. Copy it again.",
  "fault.none": "No Pill at this address.",
  "fault.notPaired": "Found it. Now paste the pairing link from that device.",
  "fault.unpaired": "This link was used or has expired. Copy a new one.",
  "fault.elsewhere": "This link is for a different device. Copy a new one.",
  "fault.denied": "Denied on your other device.",
  "fault.late": "Not approved in time. Copy a new link.",
  "fault.throttled": "Too many tries. Wait a minute.",
  "fault.nearOnly": "This link only works on the computer it came from. There, choose pill.link, then copy the new link.",
  "fault.ownLink": "This link is from {here}. Copy one from your other device.",
  "fault.notSaved": "Couldn't save the sign-in on {here}. Your other device approved it, so no new link is needed.",
  "fault.notLeft": "Couldn't sign this browser out. It is still signed in to Pill on this computer.",
  "fault.mixedContent": "Your browser blocks plain http from this https page. Open the http address directly, use its https address, or use the Pill app.",
  // The links on pill.dev: whole in Settings, short at the sign-in page's foot.
  // Home's first steps.
  // An overview's parts: what waits, what is being worked on, the latest notices.
  "glance.waitingOnYou": "Waiting on you",
  "glance.workingNow": "Working now",
  "glance.waitingOn": "{n} waiting on this answer",
  "glance.behind": "{n} behind",
  "glance.review": "Review: {title}",
  "glance.stuck": "{n} stuck",
  "glance.onYou": "{n} on you",
});
