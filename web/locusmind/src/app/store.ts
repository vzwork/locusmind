import { configureStore } from "@reduxjs/toolkit";
import authReducer from "./authSlice.ts";
import editorReducer from "./editorSlice.ts";
import uiReducer from "./uiSlice.ts";
import { githubApi } from "../services/githubApi.ts";

export const store = configureStore({
  devTools: false,
  reducer: {
    auth: authReducer,
    editor: editorReducer,
    ui: uiReducer,
    [githubApi.reducerPath]: githubApi.reducer,
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware().concat(githubApi.middleware),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
export type AppStore = typeof store;
