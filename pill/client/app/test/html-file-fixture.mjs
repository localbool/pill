// A web page as an agent writes one for a person: one self-contained `index.html`, everything on it drawn by its own
// script (nothing in its body but an empty root), so a preview that runs no script shows a blank white page. It does
// what such prototypes do at their first line: keeps its state in `localStorage`, posts through a `<form>`, and styles
// itself for the browser's own defaults (no ground or ink named for its cards). Over 300 lines, one of them long, so its
// Source scrolls both ways.

const PEOPLE = ["Ines Marlow", "Tomas Reed", "Priya Anand", "Jonah Vale", "Lena Fisk", "Omar Haddad"];
const WORDS = ["Morning light on the harbour.", "Shipped the new onboarding today.", "Anyone up for a run at six?", "Notes from the studio visit.", "The bakery on the corner is open again.", "Trying a slower week."];
const POSTS = Array.from({ length: 290 }, (_, i) => `    { id: ${i + 1}, who: ${JSON.stringify(PEOPLE[i % PEOPLE.length])}, text: ${JSON.stringify(WORDS[i % WORDS.length])}, likes: ${(i * 7) % 43} },`).join("\n");

/** How many posts the page draws at first. */
export const SHOWN = 12;

export const PROTOTYPE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Gather</title>
  <style>
    * { box-sizing: border-box; }
    html { background: #fbf7f0; }
    body { margin: 0; font-family: system-ui, sans-serif; }
    .app { max-width: 40rem; margin: 0 auto; padding: 1.5rem 1rem; }
    h1 { margin: 0 0 1rem; font-size: 1.75rem; }
    form { display: flex; gap: .5rem; margin: 0 0 1rem; }
    input { flex: 1; min-width: 0; padding: .625rem 1rem; border: 0; border-radius: 999px; background: #fff; font: inherit; }
    button { padding: .625rem 1rem; border: 0; border-radius: 999px; background: #a63d2f; color: #fff; font: inherit; cursor: pointer; }
    article { margin: 0 0 .75rem; padding: 1rem; border-radius: 1rem; background: #fff; }
    article p { margin: .25rem 0 .75rem; }
    article button { background: #f3e6dc; color: #6b2a20; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script>
  const WIDE = ${JSON.stringify("a long line that runs well past the edge of any window ".repeat(12).trim())};
  const POSTS = [
${POSTS}
  ];
  const kept = JSON.parse(localStorage.getItem("gather.liked") || "[]");
  const liked = new Set(kept);
  const root = document.getElementById("root");
  root.innerHTML = '<main class="app"><h1>Gather</h1><form id="compose"><input id="words" required placeholder="What is on your mind?"><button id="post">Post</button></form><section id="feed"></section></main>';
  const feed = document.getElementById("feed");
  const card = (post) => {
    const el = document.createElement("article");
    el.innerHTML = "<strong></strong><p></p><button type='button'></button>";
    el.querySelector("strong").textContent = post.who;
    el.querySelector("p").textContent = post.text;
    const like = el.querySelector("button");
    const say = () => (like.textContent = "Like " + (post.likes + (liked.has(post.id) ? 1 : 0)));
    like.onclick = () => {
      liked.has(post.id) ? liked.delete(post.id) : liked.add(post.id);
      localStorage.setItem("gather.liked", JSON.stringify([...liked]));
      say();
    };
    say();
    return el;
  };
  for (const post of POSTS.slice(0, ${SHOWN})) feed.append(card(post));
  document.getElementById("compose").addEventListener("submit", (e) => {
    e.preventDefault();
    const words = document.getElementById("words");
    feed.prepend(card({ id: Date.now(), who: "You", text: words.value, likes: 0 }));
    words.value = "";
  });
  </script>
</body>
</html>
`;
