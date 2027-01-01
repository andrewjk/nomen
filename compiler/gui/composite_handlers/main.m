void test_poke_next(unsigned long long self_pager_next_handle) {
				((void(*)(id, SEL, id))objc_msgSend)(
					(id)self_pager_next_handle, sel_registerName("performClick:"), (id)0);
			}
