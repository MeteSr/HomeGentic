import { create } from "zustand";

/** The assistant panel on every signed-in page (components/assistant/AssistantDock). */
interface AssistantStore {
  open: boolean;
  /** Text to put in the box when it opens; the user sends it. */
  draft: string;
  openAssistant: (draft?: string) => void;
  toggle: () => void;
  close: () => void;
}

export const useAssistantStore = create<AssistantStore>((set) => ({
  open: false,
  draft: "",
  openAssistant: (draft = "") => set({ open: true, draft }),
  toggle: () => set((s) => ({ open: !s.open, draft: "" })),
  close: () => set({ open: false, draft: "" }),
}));
