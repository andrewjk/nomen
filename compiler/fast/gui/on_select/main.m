void test_poke_seg(unsigned long long self_seg_handle) {
				((void(*)(id, SEL, long))objc_msgSend)((id)self_seg_handle, sel_registerName("setSelectedSegment:"), 1);
				((void(*)(id, SEL, id))objc_msgSend)((id)self_seg_handle, sel_registerName("performClick:"), (id)0);
			}
