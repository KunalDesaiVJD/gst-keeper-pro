import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { installChunkReloadHandler } from "./lib/chunkReload";
import { startHelperBridge } from "./lib/helperBridge";
import { loadFirmBrandWithin } from "./lib/firmBrandLoad";
import { loadLicence } from "./lib/licence";

// A tab open across a deploy asks for chunks that are gone: load the new build.
installChunkReloadHandler();

// GST Keeper Helper (beta): with no extension in this browser, reach the
// extension inside the Helper on this PC (src/lib/helperBridge.ts).
startHelperBridge();

// The firm's name and logo (firm_profile) before the first paint; the cached
// copy shows at once, and a slow network waits at most 1.5 s.
// The licence (none on the seller's own database): which screens open, and the banner.
void loadLicence();
loadFirmBrandWithin(1500).finally(() => {
  createRoot(document.getElementById("root")!).render(<App />);
});
