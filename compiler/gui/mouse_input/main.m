void test_poke_mouse(unsigned long long win_handle) {
				id w = (id)win_handle;
				id cv = ((id(*)(id, SEL))objc_msgSend)(w, sel_registerName("contentView"));
				CGRect f = ((CGRect(*)(id, SEL))objc_msgSend)(cv, sel_registerName("frame"));
				id nsapp = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
				CGEventRef cge = CGEventCreateMouseEvent(NULL, kCGEventOtherMouseDown, ((NSPoint){50.0, f.size.height - 12.0}), kCGMouseButtonCenter);
				CGEventSetIntegerValueField(cge, kCGMouseEventClickState, 2); // double-click
				CGEventSetFlags(cge, kCGEventFlagMaskCommand);               // Command held
				id evt = ((id(*)(id, SEL, void *))objc_msgSend)(
					(id)objc_getClass("NSEvent"), sel_registerName("eventWithCGEvent:"), (void *)cge);
				CFRelease(cge);
				((void(*)(id, SEL, id, BOOL))objc_msgSend)(nsapp, sel_registerName("postEvent:atStart:"), evt, 0);
			}
void test_poke_scroll(void) {
				id nsapp = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
				CGEventRef cge = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitLine, 1, 5);
				id evt = ((id(*)(id, SEL, void *))objc_msgSend)(
					(id)objc_getClass("NSEvent"), sel_registerName("eventWithCGEvent:"), (void *)cge);
				CFRelease(cge);
				((void(*)(id, SEL, id, BOOL))objc_msgSend)(nsapp, sel_registerName("postEvent:atStart:"), evt, 0);
			}
