import { useEffect } from "react";
import { installNativeFileSave } from "@/lib/native-file-save";
import { installSafeAreaPolyfill } from "@/lib/native-safe-area";

if (typeof window !== "undefined") {
  void installNativeFileSave();
}

/** Mounts once at the root. No-op in the browser; on the APK it pads for the status and gesture bars and routes blob downloads through the native save picker. */
export function NativeSafeArea() {
  useEffect(() => {
    void installSafeAreaPolyfill();
    void installNativeFileSave();
  }, []);
  return null;
}
