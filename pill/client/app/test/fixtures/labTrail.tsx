// The trail as `kit/Crumbs.tsx` draws one crumb of it, still, for a lab with no router and no rows behind it: the Inbox
// over an ask's page, or (`label`) a settings area before its page's title. The header it stands in says `data-trail`, as
// the real one does.

import type { JSX } from "@solidjs/web";
import { Ic } from "../../src/ui";
import "../../src/kit/crumbs.css";

export const LabTrail = (p: { label?: string }): JSX.Element => (
  <nav class="u-cr" aria-label="Breadcrumb" data-shape={p.label ? "inline" : "stacked"} data-room="tight">
    <ol role="list">
      <li class="u-cr-it" data-parent="" data-short={(p.label ?? "Inbox").length < 6 ? "" : undefined}>
        <a class="u-cr-a" href="#/inbox">
          <span class="u-cr-g">
            {p.label ? null : <Ic i="i-ask" class="u-ic u-cr-i" />}
            <span class="u-cr-l">{p.label ?? "Inbox"}</span>
          </span>
          <Ic i="i-chev" class="u-ic u-cr-c" />
        </a>
      </li>
    </ol>
  </nav>
);
