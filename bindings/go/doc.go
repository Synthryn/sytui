// Package sytui provides a small Go wrapper over the SyTUI C ABI.
//
// Scene updates cross the native boundary as one encoded mutation batch. The
// wrapper copies all data returned by Rust before releasing the C-owned drain
// storage, so Go callers never retain native pointers.
package sytui
