import { Component } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || "Unexpected rendering error.",
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="luna-card neu-card mx-auto my-8 max-w-lg space-y-4 p-6">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5" style={{ color: "var(--accent)" }} />
            <h2 className="text-base font-bold">Something went wrong</h2>
          </div>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            {this.state.message}
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: "" })}
            className="luna-focus neu-button tap-target luna-btn luna-btn-primary"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reload view</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
