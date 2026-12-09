import { ENGrid, EngridLogger } from "@4site/engrid-scripts";
import { BequestLightbox } from "./bequest-lightbox";
import { GdcpManager } from "./gdcp/gdcp-manager";

/**
 * Regive creates its iframe as soon as it initializes, so the top-level
 * Thank You page injects it only after the QCB queue and bequest lightbox
 * finish. Its chain="false" form receives the supporter response captured
 * before those flows began, rather than relying on EN's mutated session.
 */
export class Regive {
  private logger: EngridLogger = new EngridLogger(
    "Regive",
    "lightgray",
    "darkgreen",
    "🔁"
  );

  private static readonly scriptUrl =
    "https://aaf1a18515da0e792f78-c27fdabe952dfc357fe25ebf5c8897ee.ssl.cf5.rackcdn.com/2246/regive-dev.js";

  private static readonly prefillFields = [
    "firstName",
    "lastName",
    "emailAddress",
    "address1",
    "address2",
    "city",
    "region",
    "postcode",
    "country",
    "phoneNumber2",
  ];

  private static readonly thanksDuration = 6000;

  private readonly lightbox: HTMLElement | null = null;
  private bound = false;

  constructor(
    private pageDataPromise: Promise<Record<
      string,
      unknown
    > | null> | null = null
  ) {
    this.lightbox = document.querySelector<HTMLElement>(".tnc-regive-lightbox");
    this.moveInlineAsk();

    const embedded = this.isEmbedded();
    if (!embedded && !document.querySelector("regive")) return;

    this.listenForMessages();
    if (this.lightbox) {
      this.bindControls();
      document.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Escape") this.dismiss();
      });
    }

    // The Thank You page inside the Regive iframe (reached after a Regive
    // submission) needs the bundle immediately to report the result to its
    // parent; the queue and bequest lightbox are top-level concerns.
    if (embedded) {
      this.activate("embedded page");
      return;
    }

    GdcpManager.qcbChainDecided()
      .then(() => BequestLightbox.settled())
      .then(() =>
        this.activate("QCB iframe queue and bequest lightbox settled")
      );
  }

  private activate(reason: string): void {
    if (!document.querySelector("regive")) return;
    // A surviving template script tag means Regive already self-initialized
    // ungated; injecting again would double-init it.
    if (document.querySelector("script[src*='regive']")) {
      this.logger.log(
        "Regive script is already on the page. It should be removed from " +
          "the Thank You page in EN — the theme controls activation."
      );
      return;
    }
    this.logger.log(`Activating Regive: ${reason}.`);
    const script = document.createElement("script");
    // Regive detects debug mode from its own script src.
    const debug = ENGrid.getUrlParameter("debug") == "true" ? "?debug" : "";
    script.src = Regive.scriptUrl + debug;
    document.body.appendChild(script);
  }

  private isEmbedded(): boolean {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }

  private moveInlineAsk(): void {
    const wrapper = document.querySelector<HTMLElement>(".tnc-regive-inline");
    if (!wrapper) return;

    const copyBlock = document.querySelector(
      ".en__component--copyblock.recurring-frequency-annual-hide"
    );
    if (!copyBlock) {
      this.logger.log("No recurring-frequency-annual-hide copy block found");
      return;
    }

    const rule = copyBlock.querySelector("hr");
    if (!rule) {
      this.logger.log("Copy block has no rule to insert above");
      return;
    }

    // The code block the tag came from is left in place: EN gives code blocks
    // no margin or padding, so an emptied one renders at zero height.
    rule.insertAdjacentElement("beforebegin", wrapper);
    this.logger.log(
      "Moved the Regive ask above the rule in the thank-you copy"
    );
  }

  private listenForMessages(): void {
    window.addEventListener("message", (event: MessageEvent) => {
      switch (this.regiveAction(event.data)) {
        case "ready":
          void this.sendPrefill(event);
          break;
        case "loaded":
          // The close controls live inside a same-origin iframe built from a
          // <template>, so their scripts never execute and the parent binds them.
          if (this.lightbox) this.bindControls();
          break;
        case "success":
          if (this.lightbox) this.dismissAfterThanks();
          break;
      }
    });
  }

  private async sendPrefill(event: MessageEvent): Promise<void> {
    const iframe = Array.from(
      document.querySelectorAll<HTMLIFrameElement>(
        ".regive-container iframe.regive-iframe"
      )
    ).find((frame) => frame.contentWindow === event.source);
    if (!iframe) return;

    const targetOrigin = new URL(iframe.src).origin;
    if (targetOrigin === "null" || event.origin !== targetOrigin) return;

    const pageData = await this.pageDataPromise;
    if (!pageData) {
      this.logger.error("No supporter page data available for Regive prefill.");
      return;
    }

    const value: Record<string, string> = {};
    Regive.prefillFields.forEach((field) => {
      const fieldValue = pageData[field];
      value[`supporter.${field}`] =
        typeof fieldValue === "string" ? fieldValue : "";
    });

    (event.source as Window).postMessage(
      { sender: "regive", action: "prefill", value },
      targetOrigin
    );
    this.logger.log("Sent supporter prefill to Regive.");
  }

  private regiveAction(data: unknown): string | null {
    if (typeof data !== "object" || data === null) return null;
    const message = data as { sender?: unknown; action?: unknown };
    if (message.sender !== "regive") return null;
    return typeof message.action === "string" ? message.action : null;
  }

  // Regive ignores its own `exit` action once the banner is marked
  // successful, so without this the thank-you panel would block the page
  // forever.
  private dismissAfterThanks(): void {
    this.logger.log("Gift accepted — closing the lightbox shortly");
    window.setTimeout(() => this.dismiss(), Regive.thanksDuration);
  }

  private bindControls(): void {
    if (this.bound) return;
    const frame = this.lightbox?.querySelector("iframe");
    const doc = frame?.contentDocument;
    if (!doc) return;

    const controls = doc.querySelectorAll<HTMLElement>(
      ".tnc-regive-3__close, .tnc-regive-3__decline"
    );
    if (controls.length === 0) {
      this.logger.log("Banner has no close controls to bind");
      return;
    }

    controls.forEach((control) => {
      control.addEventListener("click", () => this.dismiss());
    });
    this.bound = true;
    this.logger.log("Bound the lightbox close controls");
  }

  private dismiss(): void {
    // Hidden rather than removed: removing the container would tear down the
    // iframe mid-submission and cut off Regive's success/celebrate handling.
    if (this.lightbox) this.lightbox.style.display = "none";
  }
}
