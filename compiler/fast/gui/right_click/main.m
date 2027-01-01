void test_poke(unsigned long long win_handle) {
				id w = (id)win_handle;
				id cv = ((id(*)(id, SEL))objc_msgSend)(w, sel_registerName("contentView"));
				CGRect f = ((CGRect(*)(id, SEL))objc_msgSend)(cv, sel_registerName("frame"));
				NSInteger num = ((NSInteger(*)(id, SEL))objc_msgSend)(w, sel_registerName("windowNumber"));
				id nsapp = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
				id evt = ((id(*)(id, SEL, unsigned long long, NSPoint, unsigned long long, double, NSInteger, id, NSInteger, NSUInteger, float))objc_msgSend)(
					(id)objc_getClass("NSEvent"),
					sel_registerName("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:"),
					3, // NSEventTypeRightMouseDown — the pump reports it as click kind 2
					((NSPoint){50.0, f.size.height - 12.0}),
					0, 0.0, num, (id)0, 0, 1, 0.0);
				((void(*)(id, SEL, id, BOOL))objc_msgSend)(nsapp, sel_registerName("postEvent:atStart:"), evt, 0);
			}
