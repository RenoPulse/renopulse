import { INDEX_HTML } from "./html-template";
import asset1 from "../../public/app.js" with { type: "text" };
import asset2 from "../../public/styles.css" with { type: "text" };
import asset3 from "../../public/favicon.svg" with { type: "text" };
import asset4 from "../../public/css/adaptation-reset.css" with { type: "text" };
import asset5 from "../../public/css/animations.css" with { type: "text" };
import asset6 from "../../public/css/base.css" with { type: "text" };
import asset7 from "../../public/css/connection.css" with { type: "text" };
import asset8 from "../../public/css/diagnostics-chart-recording.css" with { type: "text" };
import asset9 from "../../public/css/dtc.css" with { type: "text" };
import asset10 from "../../public/css/fan-card.css" with { type: "text" };
import asset11 from "../../public/css/fan-controls.css" with { type: "text" };
import asset12 from "../../public/css/forms.css" with { type: "text" };
import asset13 from "../../public/css/gauges.css" with { type: "text" };
import asset14 from "../../public/css/hardware-test.css" with { type: "text" };
import asset15 from "../../public/css/key-value.css" with { type: "text" };
import asset16 from "../../public/css/layout.css" with { type: "text" };
import asset17 from "../../public/css/live-data.css" with { type: "text" };
import asset18 from "../../public/css/log.css" with { type: "text" };
import asset19 from "../../public/css/modal.css" with { type: "text" };
import asset20 from "../../public/css/raw-console.css" with { type: "text" };
import asset21 from "../../public/css/responsive.css" with { type: "text" };
import asset22 from "../../public/css/safety.css" with { type: "text" };
import asset23 from "../../public/css/scrollbars.css" with { type: "text" };
import asset24 from "../../public/css/toasts.css" with { type: "text" };
import asset25 from "../../public/css/topbar.css" with { type: "text" };
import asset26 from "../../public/css/voltage.css" with { type: "text" };
import asset27 from "../../public/js/actions/adaptations.js" with { type: "text" };
import asset28 from "../../public/js/actions/app-control.js" with { type: "text" };
import asset29 from "../../public/js/actions/connection.js" with { type: "text" };
import asset30 from "../../public/js/actions/diagnostics.js" with { type: "text" };
import asset31 from "../../public/js/actions/fan.js" with { type: "text" };
import asset32 from "../../public/js/actions/raw.js" with { type: "text" };
import asset33 from "../../public/js/actions/recording.js" with { type: "text" };
import asset34 from "../../public/js/api.js" with { type: "text" };
import asset35 from "../../public/js/constants.js" with { type: "text" };
import asset36 from "../../public/js/dom.js" with { type: "text" };
import asset37 from "../../public/js/events.js" with { type: "text" };
import asset38 from "../../public/js/main.js" with { type: "text" };
import asset39 from "../../public/js/profile-utils.js" with { type: "text" };
import asset40 from "../../public/js/render/chart.js" with { type: "text" };
import asset41 from "../../public/js/render/connection.js" with { type: "text" };
import asset42 from "../../public/js/render/diagnostics.js" with { type: "text" };
import asset43 from "../../public/js/render/fan.js" with { type: "text" };
import asset44 from "../../public/js/render/gauges.js" with { type: "text" };
import asset45 from "../../public/js/render/hardware.js" with { type: "text" };
import asset46 from "../../public/js/render/live.js" with { type: "text" };
import asset47 from "../../public/js/render/logs.js" with { type: "text" };
import asset48 from "../../public/js/render/ports.js" with { type: "text" };
import asset49 from "../../public/js/render/profiles.js" with { type: "text" };
import asset50 from "../../public/js/render.js" with { type: "text" };
import asset51 from "../../public/js/store.js" with { type: "text" };
import asset52 from "../../public/js/websocket.js" with { type: "text" };
import asset53 from "../../public/css/iac.css" with { type: "text" };
import asset54 from "../../public/js/actions/iac.js" with { type: "text" };
import asset55 from "../../public/js/render/iac.js" with { type: "text" };
import asset56 from "../../public/js/render/iac-charts.js" with { type: "text" };
import asset57 from "../../public/js/iac-assistant.js" with { type: "text" };

export const PUBLIC_ASSETS: Record<string, { body: string; type: string }> = {
  "/index.html": { body: INDEX_HTML, type: "text/html; charset=utf-8" },
  "/app.js": { body: asset1 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/styles.css": { body: asset2 as unknown as string, type: "text/css; charset=utf-8" },
  "/favicon.svg": { body: asset3 as unknown as string, type: "image/svg+xml" },
  "/css/adaptation-reset.css": { body: asset4 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/animations.css": { body: asset5 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/base.css": { body: asset6 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/connection.css": { body: asset7 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/diagnostics-chart-recording.css": { body: asset8 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/dtc.css": { body: asset9 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/fan-card.css": { body: asset10 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/fan-controls.css": { body: asset11 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/forms.css": { body: asset12 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/gauges.css": { body: asset13 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/hardware-test.css": { body: asset14 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/key-value.css": { body: asset15 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/layout.css": { body: asset16 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/live-data.css": { body: asset17 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/log.css": { body: asset18 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/modal.css": { body: asset19 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/raw-console.css": { body: asset20 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/responsive.css": { body: asset21 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/safety.css": { body: asset22 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/scrollbars.css": { body: asset23 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/toasts.css": { body: asset24 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/topbar.css": { body: asset25 as unknown as string, type: "text/css; charset=utf-8" },
  "/css/voltage.css": { body: asset26 as unknown as string, type: "text/css; charset=utf-8" },
  "/js/actions/adaptations.js": { body: asset27 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/actions/app-control.js": { body: asset28 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/actions/connection.js": { body: asset29 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/actions/diagnostics.js": { body: asset30 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/actions/fan.js": { body: asset31 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/actions/raw.js": { body: asset32 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/actions/recording.js": { body: asset33 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/api.js": { body: asset34 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/constants.js": { body: asset35 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/dom.js": { body: asset36 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/events.js": { body: asset37 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/main.js": { body: asset38 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/profile-utils.js": { body: asset39 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/chart.js": { body: asset40 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/connection.js": { body: asset41 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/diagnostics.js": { body: asset42 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/fan.js": { body: asset43 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/gauges.js": { body: asset44 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/hardware.js": { body: asset45 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/live.js": { body: asset46 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/logs.js": { body: asset47 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/ports.js": { body: asset48 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/profiles.js": { body: asset49 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render.js": { body: asset50 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/store.js": { body: asset51 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/websocket.js": { body: asset52 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/css/iac.css": { body: asset53 as unknown as string, type: "text/css; charset=utf-8" },
  "/js/actions/iac.js": { body: asset54 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/iac.js": { body: asset55 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/render/iac-charts.js": { body: asset56 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/js/iac-assistant.js": { body: asset57 as unknown as string, type: "text/javascript; charset=utf-8" },
  "/": { body: INDEX_HTML, type: "text/html; charset=utf-8" },
};
