void test_red_button(unsigned long long win_handle) {
			((void(*)(id, SEL, id))objc_msgSend)((id)win_handle, sel_registerName("performClose:"), (id)0);
		}
