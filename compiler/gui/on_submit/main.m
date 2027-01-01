void test_poke(unsigned long long self_name_handle, unsigned long long self_secret_handle, unsigned long long self_search_handle) {
				id nsapp = ((id(*)(id, SEL))objc_msgSend)((id)objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
				id f = (id)self_name_handle;
				((BOOL(*)(id, SEL, SEL, id, id))objc_msgSend)(nsapp, sel_registerName("sendAction:to:from:"),
					((SEL(*)(id, SEL))objc_msgSend)(f, sel_registerName("action")),
					((id(*)(id, SEL))objc_msgSend)(f, sel_registerName("target")),
					f);
				f = (id)self_secret_handle;
				((BOOL(*)(id, SEL, SEL, id, id))objc_msgSend)(nsapp, sel_registerName("sendAction:to:from:"),
					((SEL(*)(id, SEL))objc_msgSend)(f, sel_registerName("action")),
					((id(*)(id, SEL))objc_msgSend)(f, sel_registerName("target")),
					f);
				f = (id)self_search_handle;
				((BOOL(*)(id, SEL, SEL, id, id))objc_msgSend)(nsapp, sel_registerName("sendAction:to:from:"),
					((SEL(*)(id, SEL))objc_msgSend)(f, sel_registerName("action")),
					((id(*)(id, SEL))objc_msgSend)(f, sel_registerName("target")),
					f);
			}
