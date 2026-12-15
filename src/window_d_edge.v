module main

// Built with `-d edge`: no WebView2 binding needed, the UI opens in Edge's app mode.
fn open_window(url string, data_dir string) {
	open_edge_window(url, data_dir)
}

// shortcut: the Edge window is not ours to close, so a self-update exits outright (the
// next start reports an unclean exit); close the Edge process if that matters.
fn quit_app() {
	exit(0)
}
