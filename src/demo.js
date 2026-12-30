// Demo sample payloads for `render --demo`, `themes`, `doctor`, and unit tests.
// Kept out of the stdin hot-path so `agy` statusline renders avoid parsing fixture data.

export function samplePayload(variant = "default") {
  const width = process.stdout.columns || 140;

  if (variant === "fresh") {
    return {
      cwd: "/workspace/my-project",
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 1_048_576,
        used_percentage: 0,
        current_usage: null,
      },
      vcs: { type: "git", branch: "main", dirty: false },
      quota: {
        "gemini-5h": { remaining_fraction: 0.978, reset_in_seconds: 2 * 3600 + 20 * 60 },
        "gemini-weekly": { remaining_fraction: 0.887, reset_in_seconds: (3 * 24 + 21) * 3600 },
        "3p-weekly": { remaining_fraction: 1.0 },
      },
      terminal_width: width,
    };
  }

  if (variant === "chill") {
    return {
      cwd: "/workspace/my-project",
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 512000,
        used_percentage: 12.4,
        current_usage: {
          input_tokens: 4500,
          cache_read_input_tokens: 59000,
          cache_creation_input_tokens: 0,
          output_tokens: 420,
        },
      },
      vcs: { type: "git", branch: "main", dirty: false },
      quota: {
        "gemini-5h": { remaining_fraction: 0.986, reset_in_seconds: 2 * 3600 + 56 * 60 },
        "gemini-weekly": { remaining_fraction: 0.888, reset_in_seconds: (3 * 24 + 21) * 3600 },
        "3p-weekly": { remaining_fraction: 1.0 },
      },
      session_stats: {
        duration_seconds: 18 * 60,
        turns: 5,
        cache_hit_percentage: 93,
        cache_ttl_remaining_seconds: 240,
        last_turn_token_delta: 8400,
        last_turn_duration_seconds: 24,
        last_turn_tps: 118,
        session_input_tokens: 186_000,
        session_output_tokens: 4_200,
        session_cost_usd: 0.24,
      },
      terminal_width: width,
    };
  }

  if (variant === "crit") {
    return {
      cwd: "/workspace/my-project",
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 400000,
        used_percentage: 93,
        auto_compact_limit: 368000,
        current_usage: {
          input_tokens: 18000,
          cache_read_input_tokens: 342000,
          cache_creation_input_tokens: 0,
          output_tokens: 900,
        },
      },
      vcs: { type: "git", branch: "feat/solbar-v2", dirty: true },
      quota: {
        "gemini-5h": {
          remaining_fraction: 0.04,
          reset_in_seconds: 95 * 60,
          burn_eta_seconds: 14 * 60,
        },
        "gemini-weekly": {
          remaining_fraction: 0.07,
          reset_in_seconds: 18 * 3600,
          burn_eta_seconds: 3 * 3600,
        },
      },
      session_stats: {
        duration_seconds: 3 * 3600 + 14 * 60,
        turns: 47,
        cache_hit_percentage: 98,
        cache_ttl_remaining_seconds: 42,
        last_turn_token_delta: 26000,
        last_turn_duration_seconds: 95,
        last_turn_tps: 94,
        session_input_tokens: 4_850_000,
        session_output_tokens: 92_000,
        session_cost_usd: 4.82,
      },
      terminal_width: width,
    };
  }

  if (variant === "claude") {
    return {
      cwd: "/workspace/my-project",
      model: {
        id: "claude-opus-5-5-high",
        display_name: "Claude Opus 5.5 (High)",
        effort: "high",
        quota_bucket: "3p-weekly",
      },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: 24,
        auto_compact_limit: 512_000,
        current_usage: {
          input_tokens: 6_200,
          cache_read_input_tokens: 116_800,
          cache_creation_input_tokens: 0,
          output_tokens: 850,
        },
      },
      vcs: { type: "git", branch: "main", dirty: false },
      quota: {
        "3p-5h": { remaining_fraction: 0.94, reset_in_seconds: 4 * 3600 + 12 * 60 },
        "3p-weekly": { remaining_fraction: 0.86, reset_in_seconds: (5 * 24 + 8) * 3600 },
        "gemini-weekly": { remaining_fraction: 0.88, reset_in_seconds: (3 * 24 + 20) * 3600 },
      },
      session_stats: {
        duration_seconds: 26 * 60,
        turns: 7,
        cache_hit_percentage: 95,
        cache_ttl_remaining_seconds: 210,
        last_turn_token_delta: 14_000,
        last_turn_duration_seconds: 18,
        last_turn_tps: 76,
        session_input_tokens: 420_000,
        session_output_tokens: 11_400,
        session_cost_usd: 0.68,
      },
      terminal_width: width,
    };
  }

  // Default: mirrors the rich 4-line Solarized Dark reference showcase
  return {
    cwd: "/workspace/my-project",
    model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
    agent_state: "idle",
    cycle_mode: "auto",
    subagents: [{ name: "research", role: "Codebase Researcher", status: "running" }],
    context_window: {
      context_window_size: 400000,
      used_percentage: 58,
      auto_compact_limit: 367000,
      current_usage: {
        input_tokens: 2300,
        cache_read_input_tokens: 228700,
        cache_creation_input_tokens: 0,
        output_tokens: 680,
      },
    },
    vcs: { type: "git", branch: "main", dirty: false },
    quota: {
      "gemini-5h": {
        remaining_fraction: 0.91,
        reset_in_seconds: 3 * 3600 + 20 * 60,
      },
      "gemini-weekly": {
        remaining_fraction: 0.27,
        reset_in_seconds: 24 * 3600,
        burn_eta_seconds: 12 * 3600,
      },
      "3p-weekly": {
        remaining_fraction: 0.105,
        reset_in_seconds: 24 * 3600,
        burn_eta_seconds: 17 * 3600,
      },
    },
    session_stats: {
      duration_seconds: 82 * 60,
      turns: 22,
      cache_hit_percentage: 99,
      last_turn_token_delta: 13000,
      last_turn_duration_seconds: 80,
      last_turn_tps: 128,
      session_input_tokens: 1_240_000,
      session_output_tokens: 24_500,
      session_cost_usd: 1.45,
    },
    terminal_width: width,
  };
}
