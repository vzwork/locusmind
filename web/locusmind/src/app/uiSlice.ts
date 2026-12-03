import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

export type ViewMode = "edit" | "preview" | "split";

type UiState = {
  sidebarOpen: boolean;
  sidebarWidth: number | null;
  viewMode: ViewMode;
  splitPosition: number;
};

const initialState: UiState = {
  sidebarOpen: true,
  sidebarWidth: null,
  viewMode: "edit",
  splitPosition: 50,
};

const uiSlice = createSlice({
  name: "ui",
  initialState,
  reducers: {
    setSidebarOpen(state, action: PayloadAction<boolean>) {
      state.sidebarOpen = action.payload;
    },
    setSidebarWidth(state, action: PayloadAction<number>) {
      state.sidebarWidth = action.payload;
    },
    setViewMode(state, action: PayloadAction<ViewMode>) {
      state.viewMode = action.payload;
    },
    setSplitPosition(state, action: PayloadAction<number>) {
      state.splitPosition = Math.min(80, Math.max(20, action.payload));
    },
  },
});

export const {
  setSidebarOpen,
  setSidebarWidth,
  setViewMode,
  setSplitPosition,
} = uiSlice.actions;
export default uiSlice.reducer;
