import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export type EditorTab = {
  fileId: string;
  path: string;
  isDirty: boolean;
};

type EditorState = {
  tabs: EditorTab[];
  activeFileId: string | null;
};

const initialState: EditorState = {
  tabs: [],
  activeFileId: null,
};

const editorSlice = createSlice({
  name: "editor",
  initialState,
  reducers: {
    openEditorTab(state, action: PayloadAction<{ fileId: string; path: string; isDirty?: boolean }>) {
      const { fileId, path, isDirty } = action.payload;
      const existing = state.tabs.find((tab) => tab.fileId === fileId);
      if (existing) {
        existing.path = path;
        if (isDirty !== undefined) existing.isDirty = isDirty;
      } else {
        state.tabs.push({ fileId, path, isDirty: isDirty ?? false });
      }
      state.activeFileId = fileId;
    },
    setActiveEditorTab(state, action: PayloadAction<string>) {
      if (state.tabs.some((tab) => tab.fileId === action.payload)) {
        state.activeFileId = action.payload;
      }
    },
    setEditorTabDirty(state, action: PayloadAction<{ fileId: string; isDirty: boolean }>) {
      const tab = state.tabs.find(({ fileId }) => fileId === action.payload.fileId);
      if (tab) tab.isDirty = action.payload.isDirty;
    },
    closeEditorTab(state, action: PayloadAction<string>) {
      const index = state.tabs.findIndex(({ fileId }) => fileId === action.payload);
      if (index < 0) return;
      state.tabs.splice(index, 1);
      if (state.activeFileId === action.payload) {
        state.activeFileId = state.tabs[Math.max(0, index - 1)]?.fileId ?? null;
      }
    },
    clearEditorTabs(state) {
      state.tabs = [];
      state.activeFileId = null;
    },
  },
});

export const {
  openEditorTab,
  setActiveEditorTab,
  setEditorTabDirty,
  closeEditorTab,
  clearEditorTabs,
} = editorSlice.actions;
export default editorSlice.reducer;
