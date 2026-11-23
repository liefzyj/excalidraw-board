import {
  CaptureUpdateAction,
  Excalidraw,
  convertToExcalidrawElements,
} from "@excalidraw/excalidraw";

(window as any).__ED_EXCALIDRAW_MODULE__ = {
  Excalidraw,
  CaptureUpdateAction,
  convertToExcalidrawElements,
};
