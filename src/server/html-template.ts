import shell from "../../public/index.html" with { type: "text" };
import adaptationModal from "../../public/html/adaptation-modal.html" with { type: "text" };
import chartCard from "../../public/html/chart-card.html" with { type: "text" };
import fanCard from "../../public/html/fan-card.html" with { type: "text" };
import fanModal from "../../public/html/fan-modal.html" with { type: "text" };
import gauges from "../../public/html/gauges.html" with { type: "text" };
import iacCard from "../../public/html/iac-card.html" with { type: "text" };
import leftColumn from "../../public/html/left-column.html" with { type: "text" };
import rawConsole from "../../public/html/raw-console.html" with { type: "text" };
import rightColumn from "../../public/html/right-column.html" with { type: "text" };
import safetyCard from "../../public/html/safety-card.html" with { type: "text" };
import topbar from "../../public/html/topbar.html" with { type: "text" };

const PARTIALS: Record<string, string> = {
  "adaptation-modal": adaptationModal as unknown as string,
  "chart-card": chartCard as unknown as string,
  "fan-card": fanCard as unknown as string,
  "fan-modal": fanModal as unknown as string,
  gauges: gauges as unknown as string,
  "iac-card": iacCard as unknown as string,
  "left-column": leftColumn as unknown as string,
  "raw-console": rawConsole as unknown as string,
  "right-column": rightColumn as unknown as string,
  "safety-card": safetyCard as unknown as string,
  topbar: topbar as unknown as string,
};

export const INDEX_HTML = (shell as unknown as string).replace(
  /<!--\s*@include\s+([a-z0-9-]+)\s*-->/g,
  (_marker, name: string) => {
    const partial = PARTIALS[name];
    if (partial === undefined) throw new Error(`Неизвестный HTML-фрагмент: ${name}`);
    return partial;
  },
);
