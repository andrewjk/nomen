// Synthesized input for Canvas-based controls (Canvas, TerminalView): raw
// Nomen helpers a test program includes.

// One raw helper per input kind (both native backends). The float
// parameters also cover the companion shim's float/int register shuffle.
// Key text is pinned with CGEventKeyboardSetUnicodeString, and only keys
// whose text doesn't depend on the keyboard layout check base_text.
export const HELPERS = `
func send_key = (uint64 target, int code, int flags, int unicode) {
	#if META.arch == "c" && META.platform == "macos" {
		#raw {
			CGEventRef cge = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)code, 1);
			CGEventSetFlags(cge, (CGEventFlags)flags);
			// Pin the typed text: the key code alone types whatever the
			// current keyboard layout puts there.
			UniChar ch = (UniChar)unicode;
			if (unicode) CGEventKeyboardSetUnicodeString(cge, 1, &ch);
			id evt = ((id(*)(id, SEL, void *))objc_msgSend)(
				(id)objc_getClass("NSEvent"), sel_registerName("eventWithCGEvent:"), (void *)cge);
			CFRelease(cge);
			((void(*)(id, SEL, id))objc_msgSend)((id)target, sel_registerName("keyDown:"), evt);
		}
	}
	#if META.arch == "aarch64" && META.platform == "macos" {
		#raw("c") {
			CGEventRef cge = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)code, 1);
			CGEventSetFlags(cge, (CGEventFlags)flags);
			// Pin the typed text: the key code alone types whatever the
			// current keyboard layout puts there.
			UniChar ch = (UniChar)unicode;
			if (unicode) CGEventKeyboardSetUnicodeString(cge, 1, &ch);
			id evt = ((id(*)(id, SEL, void *))objc_msgSend)(
				(id)objc_getClass("NSEvent"), sel_registerName("eventWithCGEvent:"), (void *)cge);
			CFRelease(cge);
			((void(*)(id, SEL, id))objc_msgSend)((id)target, sel_registerName("keyDown:"), evt);
		}
	}
}

func send_mouse = (uint64 target, int kind, float x, float y, int clicks) {
	send_mouse_with(target, kind, x, y, clicks, 0x20000)
}

func send_mouse_with = (uint64 target, int kind, float x, float y, int clicks, int mods) {
	#if META.arch == "c" && META.platform == "macos" {
		#raw {
			const char *sel = kind == 1 ? "mouseDown:" : kind == 6 ? "mouseDragged:" : "mouseUp:";
			NSPoint at = ((NSPoint(*)(id, SEL, NSPoint, id))objc_msgSend)(
				(id)target, sel_registerName("convertPoint:toView:"), NSMakePoint(x, y), nil);
			id evt = ((id(*)(id, SEL, unsigned long, NSPoint, unsigned long, double, long, id, long, long, float))objc_msgSend)(
				(id)objc_getClass("NSEvent"),
				sel_registerName("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:"),
				(unsigned long)kind, at, (unsigned long)mods, 0.0, 0L, nil, 0L, (long)clicks, 1.0f);
			((void(*)(id, SEL, id))objc_msgSend)((id)target, sel_registerName(sel), evt);
		}
	}
	#if META.arch == "aarch64" && META.platform == "macos" {
		#raw("c") {
			const char *sel = kind == 1 ? "mouseDown:" : kind == 6 ? "mouseDragged:" : "mouseUp:";
			NSPoint at = ((NSPoint(*)(id, SEL, NSPoint, id))objc_msgSend)(
				(id)target, sel_registerName("convertPoint:toView:"), NSMakePoint(x, y), nil);
			id evt = ((id(*)(id, SEL, unsigned long, NSPoint, unsigned long, double, long, id, long, long, float))objc_msgSend)(
				(id)objc_getClass("NSEvent"),
				sel_registerName("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:"),
				(unsigned long)kind, at, (unsigned long)mods, 0.0, 0L, nil, 0L, (long)clicks, 1.0f);
			((void(*)(id, SEL, id))objc_msgSend)((id)target, sel_registerName(sel), evt);
		}
	}
}

func send_scroll = (uint64 target, int dx, int dy) {
	#if META.arch == "c" && META.platform == "macos" {
		#raw {
			CGEventRef cge = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, (int32_t)dy, (int32_t)dx);
			id evt = ((id(*)(id, SEL, void *))objc_msgSend)(
				(id)objc_getClass("NSEvent"), sel_registerName("eventWithCGEvent:"), (void *)cge);
			CFRelease(cge);
			((void(*)(id, SEL, id))objc_msgSend)((id)target, sel_registerName("scrollWheel:"), evt);
		}
	}
	#if META.arch == "aarch64" && META.platform == "macos" {
		#raw("c") {
			CGEventRef cge = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, (int32_t)dy, (int32_t)dx);
			id evt = ((id(*)(id, SEL, void *))objc_msgSend)(
				(id)objc_getClass("NSEvent"), sel_registerName("eventWithCGEvent:"), (void *)cge);
			CFRelease(cge);
			((void(*)(id, SEL, id))objc_msgSend)((id)target, sel_registerName("scrollWheel:"), evt);
		}
	}
}

func codes = (string s, out string) {
	var sb = StringBuilder()
	var i = 0
	while i < s.length {
		if i > 0 {
			sb.append_string_view(".")
		}
		sb.append_string_view(s.char_code_at_or(i, 0).to_string())
		i += 1
	}
	return sb.to_string()
}
`;
