package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
)

// json-serde (untyped): parse the GeoJSON document into generic
// map[string]interface{} trees and re-marshal them — the DOM counterpart to
// json-serde-typed.go's struct-tag decode. The path argument is used as-is
// (unlike the early versions, which appended ".json" and silently read
// nothing when the harness passed the full filename).
//
// Workload (same as the Nomen version): parse + serialize once and print the
// serialized length, then parse + serialize n more times, dropping each
// document, and print the summed lengths. Earlier versions kept all n
// documents alive, serialized them as one array and md5-hashed it, which
// measured a different (retaining) workload than Nomen's.

func main() {
	fileName := "bench/sample.json"
	n := 10
	if len(os.Args) > 1 {
		fileName = os.Args[1]
	}
	if len(os.Args) > 2 {
		n, _ = strconv.Atoi(os.Args[2])
	}
	jsonStr, err := os.ReadFile(fileName)
	if err != nil {
		panic("read failed: " + err.Error())
	}
	var doc map[string]interface{}
	if err := json.Unmarshal(jsonStr, &doc); err != nil {
		panic("parse failed: " + err.Error())
	}
	fmt.Println(len(toJson(doc)))
	total := 0
	for i := 0; i < n; i++ {
		var d map[string]interface{}
		if err := json.Unmarshal(jsonStr, &d); err != nil {
			panic("parse failed: " + err.Error())
		}
		total += len(toJson(d))
	}
	fmt.Println(total)
}

func toJson(v interface{}) []byte {
	if bytes, err := json.Marshal(v); err == nil {
		return bytes
	}
	return []byte{}
}
