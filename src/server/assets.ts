import indexHtml from "../../public/index.html" with { type: "text" };
import appJs from "../../public/app.js" with { type: "text" };
import stylesCss from "../../public/styles.css" with { type: "text" };
import faviconSvg from "../../public/favicon.svg" with { type: "text" };

export function staticAsset(path: string): { body: string; type: string } | null {
  switch (path) {
    case "/":
    case "/index.html":
      return { body: indexHtml as unknown as string, type: "text/html; charset=utf-8" };
    case "/app.js":
      return { body: appJs as unknown as string, type: "text/javascript; charset=utf-8" };
    case "/styles.css":
      return { body: stylesCss as unknown as string, type: "text/css; charset=utf-8" };
    case "/favicon.svg":
      return { body: faviconSvg as unknown as string, type: "image/svg+xml" };
    default:
      return null;
  }
}
