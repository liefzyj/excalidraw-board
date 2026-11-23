import * as ReactNS from "react";
import * as ReactDOMNS from "react-dom";
import * as ReactDOMClientNS from "react-dom/client";
import * as JSXRuntimeNS from "react/jsx-runtime";
import "@excalidraw/excalidraw/index.css";
import { ExcalidrawBoardApp } from "./App";

// Share this shell's single React instance with the locally chunk-loaded Excalidraw IIFE bundle
(window as any).__ED_REACT_BRIDGE__ = {
  react: ReactNS,
  "react-dom": ReactDOMNS,
  "react-dom/client": ReactDOMClientNS,
  "react/jsx-runtime": JSXRuntimeNS,
};

(window as any).EXCALIDRAW_ASSET_PATH =
  "https://esm.sh/@excalidraw/excalidraw@0.18.1/dist/prod/";

const rootEl = document.getElementById("root") || document.body;
ReactDOMClientNS.createRoot(rootEl).render(
  ReactNS.createElement(ExcalidrawBoardApp)
);
