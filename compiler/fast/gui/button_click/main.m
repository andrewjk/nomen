void test_poke(unsigned long long self_btn_handle) {
				((void(*)(id, SEL, id))objc_msgSend)(
					(id)self_btn_handle, sel_registerName("performClick:"), (id)0);
			}
