void test_poke_key(long long down) {
				id nsapp = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
				CGEventRef cge = CGEventCreateKeyboardEvent(NULL, 49, down); // 49 = Space
				id evt = ((id(*)(id, SEL, void *))objc_msgSend)(
					(id)objc_getClass("NSEvent"), sel_registerName("eventWithCGEvent:"), (void *)cge);
				CFRelease(cge);
				((void(*)(id, SEL, id, BOOL))objc_msgSend)(nsapp, sel_registerName("postEvent:atStart:"), evt, 0);
			}
