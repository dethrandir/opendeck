import { createRoot } from "react-dom/client";
import { KitchenSink } from "./KitchenSink.js";
import "../styles.css";
import "./kitchen-sink.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Kitchen-sink root element not found");
}

createRoot(container).render(<KitchenSink />);
