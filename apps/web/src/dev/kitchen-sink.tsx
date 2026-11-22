import { createRoot } from "react-dom/client";
import { installGalleryAssetResolver } from "./gallery-assets.js";
import { KitchenSink } from "./KitchenSink.js";
import "../styles.css";
import "./kitchen-sink.css";

installGalleryAssetResolver();

const container = document.getElementById("root");
if (!container) {
  throw new Error("Kitchen-sink root element not found");
}

createRoot(container).render(<KitchenSink />);
