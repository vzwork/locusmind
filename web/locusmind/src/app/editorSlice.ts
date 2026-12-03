import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export type EditorTab = {
  fileId: string;
  path: string;
  isDirty: boolean;
  isPreview: boolean;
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
        const previewIndex = state.tabs.findIndex((tab) => tab.isPreview);
        const tab = { fileId, path, isDirty: isDirty ?? false, isPreview: true };
        if (previewIndex < 0) state.tabs.push(tab);
        else state.tabs[previewIndex] = tab;
      }
      state.activeFileId = fileId;
    },
    setActiveEditorTab(state, action: PayloadAction<string | null>) {
      if (action.payload === null || state.tabs.some((tab) => tab.fileId === action.payload)) {
        state.activeFileId = action.payload;
      }
    },
    pinEditorTab(state, action: PayloadAction<string>) {
      const tab = state.tabs.find(({ fileId }) => fileId === action.payload);
      if (tab) tab.isPreview = false;
    },
    updateEditorTabs(state, action: PayloadAction<{ fileId: string; path: string; isDirty?: boolean }[]>) {
      const files = new Map(action.payload.map((file) => [file.fileId, file]));
      state.tabs = state.tabs.filter((tab) => files.has(tab.fileId));
      for (const tab of state.tabs) {
        const file = files.get(tab.fileId);
        if (!file) continue;
        tab.path = file.path;
        if (file.isDirty !== undefined) tab.isDirty = file.isDirty;
      }
      if (state.activeFileId && !files.has(state.activeFileId)) state.activeFileId = null;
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
  pinEditorTab,
  updateEditorTabs,
  setEditorTabDirty,
  closeEditorTab,
  clearEditorTabs,
} = editorSlice.actions;
export default editorSlice.reducer;
