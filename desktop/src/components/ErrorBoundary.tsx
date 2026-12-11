import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary] Uncaught UI error:", error, info);
  }

  handleReload = () => {
    window.location.reload();
  };

  handleRecover = () => {
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#1e1f22] p-6 text-[#dbdee1]">
        <div className="w-full max-w-lg rounded-xl border border-rose-500/40 bg-[#2b2d31] p-6 shadow-2xl">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-rose-500/20 p-2.5 text-rose-400">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-bold text-white">
                Ứng dụng gặp lỗi hiển thị
              </h1>
              <p className="mt-1 text-xs text-[#b5bac1]">
                Một lỗi runtime đã xảy ra khi render giao diện. Bạn có thể thử
                khôi phục hoặc tải lại ứng dụng.
              </p>
            </div>
          </div>

          <div className="mt-4 max-h-40 overflow-y-auto rounded-lg border border-[#1e1f22] bg-[#1e1f22] p-3 font-mono text-xs text-rose-300">
            {this.state.error.message || "Lỗi không xác định"}
          </div>

          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={this.handleRecover}
              className="rounded-md bg-[#404249] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#4e5058]"
            >
              Thử khôi phục
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="flex items-center gap-1.5 rounded-md bg-[#5865f2] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#4752c4]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Tải lại ứng dụng
            </button>
          </div>
        </div>
      </div>
    );
  }
}
