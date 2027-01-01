void test_poke(unsigned long long self_go_handle) {
				((void(*)(id, SEL, id))objc_msgSend)(
					(id)self_go_handle, sel_registerName("performClick:"), (id)0);
			}
