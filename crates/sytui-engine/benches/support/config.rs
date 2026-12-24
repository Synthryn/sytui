pub(crate) fn messages() -> Option<usize> {
    std::env::var("SYTUI_BENCH_MESSAGES").ok().and_then(|value| value.parse().ok())
}

pub(crate) fn clones() -> Option<u64> {
    std::env::var("SYTUI_BENCH_CLONES").ok().and_then(|value| value.parse().ok())
}
