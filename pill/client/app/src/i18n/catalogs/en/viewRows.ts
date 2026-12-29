import { english } from "../../english";

// What a View's row says wherever one is listed: the sidebar, Search, a way back. Part of the first load, so it is kept
// small: a View's own screens say `views`, which comes with them.
export const viewRows = english("viewRows", {
  home: "Home",

  "slot.moved": "{title} moved to {at} of {total}",
  "slot.allCount": "All views ({n})",

  "screen.refreshing": "Refreshing",

  "list.suggested": "Suggested",
  "list.hidden": "Hidden",

  "act.thatDidNotGoThroughTry": "That did not go through. Try again.",
  "act.couldNotPinItToThe": "Could not pin it to the sidebar. Try again.",
  "act.couldNotUnpinItTryAgain": "Could not unpin it. Try again.",
  "act.couldNotPinThisFileTry": "Could not pin this file. Try again.",

  "row.suggestedPin": "Suggested pin",
  "row.suggestedView": "Suggested view",
  "row.wikiDoc": "Wiki doc",
  "row.deliverable": "Deliverable",
  "row.untitledView": "Untitled view",
  "row.view": "View",
  "row.giveItAName": "Give it a name.",
  "row.noEmojiInANamePick": "No emoji in a name. Pick an icon instead.",
  "row.via": "via view “{title}”",
  "row.viaOne": "via a view",
  "row.refreshFailed": "Refresh failed",
  "row.outOfDate": "Out of date",
  "row.noDataYet": "No data yet",
  "row.upToDate": "Up to date",
  "row.refreshWaiting": "Will refresh when the machine is back",
  "row.refreshPart": "Some data could not be refreshed. Try again.",
  "row.refreshed": "Refreshed",

  "edited.now": "Updated just now",
  "edited.minutes": "Updated {n} min ago",
  "edited.hours": "Updated {n} h ago",
  "edited.yesterday": "Updated yesterday",
  "edited.days": "Updated {n} days ago",

  "when.now": "Just now",
  "when.minutes": "{n} min ago",
  "when.hours": "{n} h ago",
  "when.yesterday": "Yesterday",
  "when.days": "{n} days ago",
});
