//go:build !linux

package main

func protectAgent(string, bool) error { return nil }
func requireLimits() error            { return nil }
func sandboxCheck(bool) error         { return nil }
func protect(string, bool) error      { return nil }
