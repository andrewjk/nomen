void test_poke(unsigned long long self_click_handle) {
				((void(*)(id, SEL, id))objc_msgSend)(
					(id)self_click_handle, sel_registerName("performClick:"), (id)0);
			}
