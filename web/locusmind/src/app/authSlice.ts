import { createSlice, type PayloadAction } from "@reduxjs/toolkit";

type AuthState = {
  githubToken: string | null;
};

const initialState: AuthState = {
  githubToken: null,
};

const authSlice = createSlice({
  name: "auth",
  initialState,
  reducers: {
    setGithubToken(state, action: PayloadAction<string>) {
      state.githubToken = action.payload;
    },
    clearGithubToken(state) {
      state.githubToken = null;
    },
  },
});

export const { setGithubToken, clearGithubToken } = authSlice.actions;
export default authSlice.reducer;
