// Wave U5-D's project page rendered to HTML on the server, for `test/uux-wave5-d-render.test.mjs`: the real components,
// with the hub, the router and the heavy screens they lean on stood in by that test's stubs.

import { renderToString } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { ProjectPage } from "../../../src/settings/ProjectParts";

export const projectPage = (project: Row, settings: Row[]) => renderToString(() => <ProjectPage project={project} settings={settings} />);
