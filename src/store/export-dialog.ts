import { create } from "zustand";

type ExportDialogState = {
  open: boolean;
  setOpen: (open: boolean) => void;
};

export const useExportDialog = create<ExportDialogState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function requestExportOpen() {
  useExportDialog.getState().setOpen(true);
}
