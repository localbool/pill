// The four gates every project has, in words: what an agent stops before. One set of names for every screen that
// shows a gate (a project's Ask before, a task's gates).

export const GATES: Record<string, { name: string; what: string }> = {
  outside: { name: "Acting outside", what: "Sending anything outside the workspace: messages, emails, posts, pull requests to others." },
  spends: { name: "Spending money", what: "Paying for anything, or using a paid service past its limits." },
  irreversible: { name: "Can't be undone", what: "Deleting, overwriting or deploying something that can't be taken back." },
  rules: { name: "Changing rules", what: "Adding or changing the rules agents follow." },
};
export const BUILT_IN = Object.keys(GATES);
