void test_send_key(unsigned long long target, long long code, long long flags, long long unicode) {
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
void test_send_mouse_with(unsigned long long target, long long kind, double x, double y, long long clicks, long long mods) {
			const char *sel = kind == 1 ? "mouseDown:" : kind == 6 ? "mouseDragged:" : "mouseUp:";
			NSPoint at = ((NSPoint(*)(id, SEL, NSPoint, id))objc_msgSend)(
				(id)target, sel_registerName("convertPoint:toView:"), NSMakePoint(x, y), nil);
			id evt = ((id(*)(id, SEL, unsigned long, NSPoint, unsigned long, double, long, id, long, long, float))objc_msgSend)(
				(id)objc_getClass("NSEvent"),
				sel_registerName("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:"),
				(unsigned long)kind, at, (unsigned long)mods, 0.0, 0L, nil, 0L, (long)clicks, 1.0f);
			((void(*)(id, SEL, id))objc_msgSend)((id)target, sel_registerName(sel), evt);
		}
void test_send_scroll(unsigned long long target, long long dx, long long dy) {
			CGEventRef cge = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, (int32_t)dy, (int32_t)dx);
			id evt = ((id(*)(id, SEL, void *))objc_msgSend)(
				(id)objc_getClass("NSEvent"), sel_registerName("eventWithCGEvent:"), (void *)cge);
			CFRelease(cge);
			((void(*)(id, SEL, id))objc_msgSend)((id)target, sel_registerName("scrollWheel:"), evt);
		}
